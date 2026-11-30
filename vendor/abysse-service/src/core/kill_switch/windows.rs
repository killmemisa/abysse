use anyhow::{Context, Result, ensure};
use std::{
    ffi::{OsStr, OsString},
    net::{Ipv4Addr, Ipv6Addr},
    os::windows::ffi::{OsStrExt, OsStringExt},
    ptr,
};
use windows_sys::{
    Win32::{
        Foundation::{
            FWP_E_ALREADY_EXISTS, FWP_E_FILTER_NOT_FOUND, FWP_E_PROVIDER_NOT_FOUND, FWP_E_SUBLAYER_NOT_FOUND,
        },
        NetworkManagement::{
            IpHelper::{ConvertInterfaceAliasToLuid, GetIfEntry2, MIB_IF_ROW2},
            Ndis::NET_LUID_LH,
            WindowsFilteringPlatform::*,
        },
        System::SystemInformation::GetSystemDirectoryW,
    },
    core::GUID,
};

struct WfpObjects {
    product: &'static str,
    provider: GUID,
    sublayer: GUID,
    filter_base: u128,
}

impl WfpObjects {
    fn filter_key(&self, slot: u32) -> GUID {
        GUID::from_u128(self.filter_base + u128::from(slot))
    }
}

// These keys identify persistent objects across service upgrades.
const ALPHA: WfpObjects = WfpObjects {
    product: "Abysse Alpha",
    provider: GUID::from_u128(0x6888027b_b04a_4df0_b891_2ba5b421ff01),
    sublayer: GUID::from_u128(0x6888027b_b04a_4df0_b891_2ba5b421ff02),
    filter_base: 0x6888027b_b04a_4df0_b891_2ba5b4220000,
};
const STABLE: WfpObjects = WfpObjects {
    product: "Abysse",
    provider: GUID::from_u128(0x92053bbc_7a6f_416a_b580_1b597b280001),
    sublayer: GUID::from_u128(0x92053bbc_7a6f_416a_b580_1b597b280002),
    filter_base: 0x92053bbc_7a6f_416a_b580_1b597b280100,
};
const OBJECTS: WfpObjects = if cfg!(feature = "alpha-channel") { ALPHA } else { STABLE };
const LAYERS: [GUID; 4] = [
    FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
];
const FILTER_SLOTS: u32 = 64;
// Private, link-local, and multicast or broadcast destinations that routers do not forward.
const LOCAL_NETWORKS_V4: [(Ipv4Addr, u32); 7] = [
    (Ipv4Addr::new(10, 0, 0, 0), 8),
    (Ipv4Addr::new(172, 16, 0, 0), 12),
    (Ipv4Addr::new(192, 168, 0, 0), 16),
    (Ipv4Addr::new(169, 254, 0, 0), 16),
    (Ipv4Addr::new(224, 0, 0, 0), 24),
    (Ipv4Addr::new(239, 255, 255, 250), 32),
    (Ipv4Addr::BROADCAST, 32),
];
const LOCAL_NETWORKS_V6: [(Ipv6Addr, u8); 7] = [
    (Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0), 10),
    (Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0), 7),
    (Ipv6Addr::new(0xff01, 0, 0, 0, 0, 0, 0, 0), 16),
    (Ipv6Addr::new(0xff02, 0, 0, 0, 0, 0, 0, 0), 16),
    (Ipv6Addr::new(0xff03, 0, 0, 0, 0, 0, 0, 0), 16),
    (Ipv6Addr::new(0xff04, 0, 0, 0, 0, 0, 0, 0), 16),
    (Ipv6Addr::new(0xff05, 0, 0, 0, 0, 0, 0, 0), 16),
];

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

fn check(code: u32, operation: &str) -> Result<()> {
    ensure!(code == 0, "Kill switch: {operation} failed (0x{code:08x})");
    Ok(())
}

struct Engine {
    handle: *mut core::ffi::c_void,
    transaction: bool,
}

impl Engine {
    fn open(transaction_flags: u32) -> Result<Self> {
        let mut handle = ptr::null_mut();
        // A non-dynamic session keeps filters alive when the service or GUI crashes.
        unsafe {
            check(
                FwpmEngineOpen0(ptr::null(), 10, ptr::null(), ptr::null(), &mut handle),
                "open WFP",
            )?
        };
        let mut engine = Self {
            handle,
            transaction: false,
        };
        unsafe {
            check(
                FwpmTransactionBegin0(handle, transaction_flags),
                "begin WFP transaction",
            )?
        };
        engine.transaction = true;
        Ok(engine)
    }

    fn remove_filters(&self) -> Result<()> {
        for slot in 0..FILTER_SLOTS {
            let code = unsafe { FwpmFilterDeleteByKey0(self.handle, &OBJECTS.filter_key(slot)) };
            if code != FWP_E_FILTER_NOT_FOUND as u32 {
                check(code, "remove WFP filter")?;
            }
        }
        Ok(())
    }

    fn register(&self) -> Result<()> {
        let mut name = wide(OsStr::new(&format!("{} Kill switch", OBJECTS.product)));
        let provider = FWPM_PROVIDER0 {
            providerKey: OBJECTS.provider,
            displayData: FWPM_DISPLAY_DATA0 {
                name: name.as_mut_ptr(),
                description: ptr::null_mut(),
            },
            flags: FWPM_PROVIDER_FLAG_PERSISTENT,
            ..Default::default()
        };
        let code = unsafe { FwpmProviderAdd0(self.handle, &provider, ptr::null_mut()) };
        if code != FWP_E_ALREADY_EXISTS as u32 {
            check(code, "register WFP provider")?;
        }
        let mut provider_key = OBJECTS.provider;
        let sublayer = FWPM_SUBLAYER0 {
            subLayerKey: OBJECTS.sublayer,
            displayData: provider.displayData,
            flags: FWPM_SUBLAYER_FLAG_PERSISTENT,
            providerKey: &mut provider_key,
            weight: 0xff00,
            ..Default::default()
        };
        let code = unsafe { FwpmSubLayerAdd0(self.handle, &sublayer, ptr::null_mut()) };
        if code != FWP_E_ALREADY_EXISTS as u32 {
            check(code, "register WFP sublayer")?;
        }
        Ok(())
    }

    fn filter(&self, slot: u32, layer: GUID, permit: bool, conditions: &mut [FWPM_FILTER_CONDITION0]) -> Result<()> {
        let action = if permit {
            "permitted VPN traffic"
        } else {
            "block direct traffic"
        };
        let mut name = wide(OsStr::new(&format!("{}: {action}", OBJECTS.product)));
        let mut provider = OBJECTS.provider;
        let mut filter = FWPM_FILTER0 {
            filterKey: OBJECTS.filter_key(slot),
            displayData: FWPM_DISPLAY_DATA0 {
                name: name.as_mut_ptr(),
                description: ptr::null_mut(),
            },
            flags: FWPM_FILTER_FLAG_PERSISTENT,
            providerKey: &mut provider,
            layerKey: layer,
            subLayerKey: OBJECTS.sublayer,
            numFilterConditions: conditions.len() as u32,
            filterCondition: conditions.as_mut_ptr(),
            ..Default::default()
        };
        filter.action.r#type = if permit { FWP_ACTION_PERMIT } else { FWP_ACTION_BLOCK };
        filter.weight.r#type = FWP_UINT8;
        filter.weight.Anonymous.uint8 = if permit { 15 } else { 0 };
        unsafe {
            check(
                FwpmFilterAdd0(self.handle, &filter, ptr::null_mut(), ptr::null_mut()),
                "add WFP filter",
            )
        }
    }

    fn commit(mut self) -> Result<()> {
        unsafe { check(FwpmTransactionCommit0(self.handle), "commit WFP transaction")? };
        self.transaction = false;
        Ok(())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        unsafe {
            if self.transaction {
                FwpmTransactionAbort0(self.handle);
            }
            FwpmEngineClose0(self.handle);
        }
    }
}

struct AppId(*mut FWP_BYTE_BLOB);

impl AppId {
    fn new(path: &OsStr) -> Result<Self> {
        let path = wide(path);
        let mut blob = ptr::null_mut();
        unsafe {
            check(
                FwpmGetAppIdFromFileName0(path.as_ptr(), &mut blob),
                "identify permitted executable",
            )?
        };
        Ok(Self(blob))
    }

    fn dhcp_host() -> Result<Self> {
        let mut buffer = vec![0u16; 32768];
        let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
        ensure!(
            length > 0 && length < buffer.len(),
            "Could not find the Windows system directory"
        );
        let mut path = OsString::from_wide(&buffer[..length]);
        path.push("\\svchost.exe");
        Self::new(&path)
    }

    fn condition(&self) -> FWPM_FILTER_CONDITION0 {
        let mut condition = scalar(FWPM_CONDITION_ALE_APP_ID, FWP_BYTE_BLOB_TYPE, 0);
        condition.conditionValue.Anonymous.byteBlob = self.0;
        condition
    }
}

impl Drop for AppId {
    fn drop(&mut self) {
        unsafe {
            FwpmFreeMemory0((&mut self.0 as *mut *mut FWP_BYTE_BLOB).cast());
        }
    }
}

fn scalar(field: GUID, kind: FWP_DATA_TYPE, value: u32) -> FWPM_FILTER_CONDITION0 {
    let mut condition = FWPM_FILTER_CONDITION0 {
        fieldKey: field,
        matchType: FWP_MATCH_EQUAL,
        ..Default::default()
    };
    condition.conditionValue.r#type = kind;
    match kind {
        FWP_UINT8 => condition.conditionValue.Anonymous.uint8 = value as u8,
        FWP_UINT16 => condition.conditionValue.Anonymous.uint16 = value as u16,
        _ => condition.conditionValue.Anonymous.uint32 = value,
    }
    condition
}

pub(super) fn interface_luid(alias: &str) -> Result<Option<u64>> {
    let alias = wide(OsStr::new(alias));
    let mut luid = NET_LUID_LH::default();
    if unsafe { ConvertInterfaceAliasToLuid(alias.as_ptr(), &mut luid) } != 0 {
        return Ok(None);
    }
    let mut row = MIB_IF_ROW2 {
        InterfaceLuid: luid,
        ..Default::default()
    };
    unsafe { check(GetIfEntry2(&mut row), "inspect TUN interface")? };
    ensure!(
        matches!(row.Type, 53 | 131),
        "Kill switch refuses a physical network adapter as TUN"
    );
    Ok(Some(unsafe { luid.Value }))
}

pub(super) fn apply(core: &str, interface: &str, local_network: bool) -> Result<bool> {
    let app = AppId::new(OsStr::new(core))?;
    let dhcp = AppId::dhcp_host()?;
    let luid = interface_luid(interface)?;
    let engine = Engine::open(0)?;
    engine.register()?;
    engine.remove_filters()?;
    rules(
        app.condition(),
        dhcp.condition(),
        luid,
        local_network,
        |slot, layer, permit, conditions| engine.filter(slot, layer, permit, conditions),
    )?;
    engine.commit().context("Kill switch rules were not committed")?;
    Ok(luid.is_some())
}

fn rules(
    core_condition: FWPM_FILTER_CONDITION0,
    dhcp_condition: FWPM_FILTER_CONDITION0,
    mut luid: Option<u64>,
    local_network: bool,
    mut add: impl FnMut(u32, GUID, bool, &mut [FWPM_FILTER_CONDITION0]) -> Result<()>,
) -> Result<()> {
    let mut local_v4 = LOCAL_NETWORKS_V4.map(|(address, prefix)| FWP_V4_ADDR_AND_MASK {
        addr: address.to_bits(),
        mask: u32::MAX << (32 - prefix),
    });
    let mut local_v6 = LOCAL_NETWORKS_V6.map(|(address, prefix)| FWP_V6_ADDR_AND_MASK {
        addr: address.octets(),
        prefixLength: prefix,
    });
    for (index, layer) in LAYERS.iter().copied().enumerate() {
        let base = index as u32 * 16;
        add(base, layer, false, &mut [])?;
        add(base + 1, layer, true, &mut [core_condition])?;
        let mut loopback = scalar(FWPM_CONDITION_FLAGS, FWP_UINT32, FWP_CONDITION_FLAG_IS_LOOPBACK);
        loopback.matchType = FWP_MATCH_FLAGS_ALL_SET;
        add(base + 2, layer, true, &mut [loopback])?;
        if let Some(luid) = luid.as_mut() {
            let mut tun = scalar(FWPM_CONDITION_IP_LOCAL_INTERFACE, FWP_UINT64, 0);
            tun.conditionValue.Anonymous.uint64 = luid;
            add(base + 3, layer, true, &mut [tun])?;
        }
        // Link configuration must keep working while ordinary traffic is blocked.
        let ipv6 = index >= 2;
        add(
            base + 4,
            layer,
            true,
            &mut [
                dhcp_condition,
                scalar(FWPM_CONDITION_IP_PROTOCOL, FWP_UINT8, 17),
                scalar(FWPM_CONDITION_IP_LOCAL_PORT, FWP_UINT16, if ipv6 { 546 } else { 68 }),
                scalar(FWPM_CONDITION_IP_REMOTE_PORT, FWP_UINT16, if ipv6 { 547 } else { 67 }),
            ],
        )?;
        if ipv6 {
            for (offset, icmp_type) in [133, 134, 135, 136].into_iter().enumerate() {
                add(
                    base + 5 + offset as u32,
                    layer,
                    true,
                    &mut [
                        scalar(FWPM_CONDITION_IP_PROTOCOL, FWP_UINT8, 58),
                        scalar(FWPM_CONDITION_IP_LOCAL_PORT, FWP_UINT16, icmp_type),
                    ],
                )?;
            }
        }
        if local_network {
            let mut conditions: Vec<_> = if ipv6 {
                local_v6
                    .iter_mut()
                    .map(|network| {
                        let mut condition = scalar(FWPM_CONDITION_IP_REMOTE_ADDRESS, FWP_V6_ADDR_MASK, 0);
                        condition.conditionValue.Anonymous.v6AddrMask = network;
                        condition
                    })
                    .collect()
            } else {
                local_v4
                    .iter_mut()
                    .map(|network| {
                        let mut condition = scalar(FWPM_CONDITION_IP_REMOTE_ADDRESS, FWP_V4_ADDR_MASK, 0);
                        condition.conditionValue.Anonymous.v4AddrMask = network;
                        condition
                    })
                    .collect()
            };
            // WFP ORs conditions on the same field. DNS to the router would resolve names outside the tunnel.
            let mut dns = scalar(FWPM_CONDITION_IP_REMOTE_PORT, FWP_UINT16, 53);
            dns.matchType = FWP_MATCH_NOT_EQUAL;
            conditions.push(dns);
            add(base + 9, layer, true, &mut conditions)?;
        }
    }
    Ok(())
}

pub(super) fn ensure_released() -> Result<()> {
    let engine = Engine::open(FWPM_TXN_READ_ONLY)?;
    for slot in 0..FILTER_SLOTS {
        let mut filter = ptr::null_mut();
        let code = unsafe { FwpmFilterGetByKey0(engine.handle, &OBJECTS.filter_key(slot), &mut filter) };
        if code == FWP_E_FILTER_NOT_FOUND as u32 {
            continue;
        }
        check(code, "inspect WFP filter")?;
        unsafe { FwpmFreeMemory0((&mut filter as *mut *mut FWPM_FILTER0).cast()) };
        anyhow::bail!("Kill switch filters exist without saved ownership; use the matching product uninstaller");
    }
    engine.commit()
}

pub(super) fn release() -> Result<()> {
    let engine = Engine::open(0)?;
    engine.remove_filters()?;
    let code = unsafe { FwpmSubLayerDeleteByKey0(engine.handle, &OBJECTS.sublayer) };
    if code != FWP_E_SUBLAYER_NOT_FOUND as u32 {
        check(code, "remove WFP sublayer")?;
    }
    let code = unsafe { FwpmProviderDeleteByKey0(engine.handle, &OBJECTS.provider) };
    if code != FWP_E_PROVIDER_NOT_FOUND as u32 {
        check(code, "remove WFP provider")?;
    }
    engine.commit()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn same_guid(a: GUID, b: GUID) -> bool {
        (a.data1, a.data2, a.data3, a.data4) == (b.data1, b.data2, b.data3, b.data4)
    }

    #[test]
    fn missing_tun_still_blocks_both_ip_families_and_directions() -> Result<()> {
        let mut blocked = Vec::new();
        let app = scalar(FWPM_CONDITION_ALE_APP_ID, FWP_BYTE_BLOB_TYPE, 0);
        rules(app, app, None, true, |_, layer, permit, conditions| {
            if !permit {
                assert!(conditions.is_empty());
                blocked.push(layer);
            } else {
                assert!(
                    !conditions.is_empty(),
                    "An unconditional permit would bypass Kill switch"
                );
                assert!(
                    !conditions
                        .iter()
                        .any(|condition| same_guid(condition.fieldKey, FWPM_CONDITION_IP_LOCAL_INTERFACE))
                );
            }
            Ok(())
        })?;
        assert_eq!(blocked.len(), 4);
        for layer in LAYERS {
            assert!(blocked.iter().any(|actual| same_guid(*actual, layer)));
        }
        Ok(())
    }

    #[test]
    fn only_the_specific_tun_luid_gets_an_interface_exception() -> Result<()> {
        let mut interfaces = 0;
        let app = scalar(FWPM_CONDITION_ALE_APP_ID, FWP_BYTE_BLOB_TYPE, 0);
        rules(app, app, Some(1234), true, |_, _, permit, conditions| {
            for condition in conditions {
                if same_guid(condition.fieldKey, FWPM_CONDITION_IP_LOCAL_INTERFACE) {
                    assert!(permit);
                    assert_eq!(condition.matchType, FWP_MATCH_EQUAL);
                    assert_eq!(unsafe { *condition.conditionValue.Anonymous.uint64 }, 1234);
                    interfaces += 1;
                }
            }
            Ok(())
        })?;
        assert_eq!(interfaces, 4);
        Ok(())
    }

    #[test]
    fn dhcp_exception_requires_the_system_host_and_both_ports() -> Result<()> {
        let app = scalar(FWPM_CONDITION_ALE_APP_ID, FWP_BYTE_BLOB_TYPE, 0);
        let mut exceptions = 0;
        rules(app, app, None, true, |slot, _, permit, conditions| {
            if slot % 16 == 4 {
                assert!(permit);
                assert_eq!(conditions.len(), 4);
                for field in [
                    FWPM_CONDITION_ALE_APP_ID,
                    FWPM_CONDITION_IP_PROTOCOL,
                    FWPM_CONDITION_IP_LOCAL_PORT,
                    FWPM_CONDITION_IP_REMOTE_PORT,
                ] {
                    assert!(conditions.iter().any(|condition| same_guid(condition.fieldKey, field)));
                }
                exceptions += 1;
            }
            Ok(())
        })?;
        assert_eq!(exceptions, 4);
        Ok(())
    }

    fn covered(conditions: &[FWPM_FILTER_CONDITION0], address: std::net::IpAddr) -> bool {
        conditions
            .iter()
            .filter(|condition| same_guid(condition.fieldKey, FWPM_CONDITION_IP_REMOTE_ADDRESS))
            .any(|condition| unsafe {
                match address {
                    std::net::IpAddr::V4(address) => {
                        condition.conditionValue.r#type == FWP_V4_ADDR_MASK && {
                            let network = &*condition.conditionValue.Anonymous.v4AddrMask;
                            address.to_bits() & network.mask == network.addr
                        }
                    }
                    std::net::IpAddr::V6(address) => {
                        condition.conditionValue.r#type == FWP_V6_ADDR_MASK && {
                            let network = &*condition.conditionValue.Anonymous.v6AddrMask;
                            let mask = u128::MAX << (128 - u32::from(network.prefixLength));
                            address.to_bits() & mask == u128::from_be_bytes(network.addr)
                        }
                    }
                }
            })
    }

    #[test]
    fn local_network_exception_is_optional_and_excludes_dns_and_public_addresses() -> Result<()> {
        let app = scalar(FWPM_CONDITION_ALE_APP_ID, FWP_BYTE_BLOB_TYPE, 0);
        for allowed in [false, true] {
            let mut exceptions = 0;
            rules(app, app, None, allowed, |slot, layer, permit, conditions| {
                if !conditions
                    .iter()
                    .any(|condition| same_guid(condition.fieldKey, FWPM_CONDITION_IP_REMOTE_ADDRESS))
                {
                    return Ok(());
                }
                assert!(permit);
                assert_eq!(slot % 16, 9);
                let ports: Vec<_> = conditions
                    .iter()
                    .filter(|condition| same_guid(condition.fieldKey, FWPM_CONDITION_IP_REMOTE_PORT))
                    .collect();
                assert_eq!(ports.len(), 1);
                assert_eq!(ports[0].matchType, FWP_MATCH_NOT_EQUAL);
                assert_eq!(unsafe { ports[0].conditionValue.Anonymous.uint16 }, 53);
                let (local, public): (&[&str], &[&str]) = if same_guid(layer, LAYERS[0]) || same_guid(layer, LAYERS[1])
                {
                    (
                        &[
                            "10.1.2.3",
                            "172.31.0.1",
                            "192.168.1.1",
                            "169.254.0.9",
                            "224.0.0.251",
                            "239.255.255.250",
                            "255.255.255.255",
                        ],
                        &["8.8.8.8", "172.32.0.1", "100.64.0.1", "198.18.0.1", "239.1.2.3"],
                    )
                } else {
                    (
                        &["fe80::1", "fd00::1", "ff02::fb", "ff05::c"],
                        &["2001:4860:4860::8888", "ff0e::1"],
                    )
                };
                for address in local {
                    assert!(covered(conditions, address.parse()?), "{address} must stay reachable");
                }
                for address in public {
                    assert!(!covered(conditions, address.parse()?), "{address} must stay blocked");
                }
                exceptions += 1;
                Ok(())
            })?;
            assert_eq!(exceptions, if allowed { 4 } else { 0 });
        }
        Ok(())
    }

    #[test]
    fn channels_have_disjoint_objects_and_preserve_all_legacy_alpha_keys() {
        assert!(same_guid(
            ALPHA.provider,
            GUID::from_u128(0x6888027b_b04a_4df0_b891_2ba5b421ff01)
        ));
        assert!(same_guid(
            ALPHA.sublayer,
            GUID::from_u128(0x6888027b_b04a_4df0_b891_2ba5b421ff02)
        ));
        for slot in 0..64 {
            let legacy = GUID::from_u128(0x6888027b_b04a_4df0_b891_2ba5b4220000 + u128::from(slot));
            assert!(same_guid(ALPHA.filter_key(slot), legacy));
        }
        let mut keys = std::collections::HashSet::new();
        for channel in [ALPHA, STABLE] {
            for k in [channel.provider, channel.sublayer]
                .into_iter()
                .chain((0..FILTER_SLOTS).map(|i| channel.filter_key(i)))
            {
                assert!(keys.insert((k.data1, k.data2, k.data3, k.data4)));
            }
        }
        let expected = match crate::channel::CHANNEL_IDENTITY.id {
            "alpha" => ALPHA,
            "production" => STABLE,
            other => panic!("Unexpected Kill switch channel: {other}"),
        };
        assert!(same_guid(OBJECTS.provider, expected.provider));
        assert!(same_guid(OBJECTS.sublayer, expected.sublayer));
        assert_eq!(OBJECTS.filter_base, expected.filter_base);
        assert_eq!(FILTER_SLOTS, 64);
        assert_eq!(LAYERS.len() * 16, FILTER_SLOTS as usize);
    }
}
