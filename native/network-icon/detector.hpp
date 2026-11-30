#pragma once
#include "protocol.hpp"
#include <winsock2.h>
#include <ws2ipdef.h>
#include <iphlpapi.h>
#include <netioapi.h>
#include <wlanapi.h>
#include <vector>
#include <string>
#include <string_view>

namespace abysse {
struct Network {
    const char* state = "unknown";
    uint32_t bars = 0;
};

struct Uplink { Network network; GUID wifi_guid{}; };

// Mixed physical uplinks are deliberately inconclusive; do not guess the VPN's egress.
inline Uplink select_uplink(const MIB_IF_ROW2* rows, ULONG count) {
    GUID wifi_guid{};
    unsigned physical = 0, wireless = 0;
    for (ULONG i = 0; i < count; ++i) {
        const auto& row = rows[i];
        if (row.OperStatus != IfOperStatusUp || !row.InterfaceAndOperStatusFlags.HardwareInterface ||
            row.MediaConnectState != MediaConnectStateConnected) continue;
        if (row.Type == IF_TYPE_SOFTWARE_LOOPBACK) continue;
        ++physical;
        if (row.Type == IF_TYPE_IEEE80211) { ++wireless; wifi_guid = row.InterfaceGuid; }
    }
    if (physical == 0) return {{"offline"}};
    if (physical != 1) return {{"ambiguous"}};
    if (wireless != 1) return {{"ethernet"}};
    return {{"wifi"}, wifi_guid};
}

inline Network detect_network() {
    MIB_IF_TABLE2* table = nullptr;
    if (GetIfTable2(&table) != NO_ERROR) return {};
    auto uplink = select_uplink(table->Table, table->NumEntries);
    FreeMibTable(table);
    if (std::string_view(uplink.network.state) != "wifi") return uplink.network;
    HANDLE wlan = nullptr;
    DWORD negotiated = 0;
    DWORD result = WlanOpenHandle(2, nullptr, &negotiated, &wlan);
    if (result != ERROR_SUCCESS) return {"signal_unavailable"};
    DWORD size = 0;
    WLAN_CONNECTION_ATTRIBUTES* attributes = nullptr;
    WLAN_OPCODE_VALUE_TYPE type{};
    result = WlanQueryInterface(wlan, &uplink.wifi_guid, wlan_intf_opcode_current_connection,
        nullptr, &size, reinterpret_cast<void**>(&attributes), &type);
    Network network{"signal_unavailable"};
    if (result == ERROR_SUCCESS && attributes && size >= sizeof(*attributes) &&
        attributes->isState == wlan_interface_state_connected &&
        attributes->wlanAssociationAttributes.wlanSignalQuality > 0 &&
        attributes->wlanAssociationAttributes.wlanSignalQuality <= 100) {
        network = {"wifi", signal_bars(attributes->wlanAssociationAttributes.wlanSignalQuality)};
    }
    if (attributes) WlanFreeMemory(attributes);
    WlanCloseHandle(wlan, nullptr);
    return network;
}

inline bool tun_present(const std::wstring& alias) {
    MIB_IF_TABLE2* table = nullptr;
    if (GetIfTable2(&table) != NO_ERROR) return false;
    bool found = false;
    for (ULONG i = 0; i < table->NumEntries; ++i) {
        const auto& row = table->Table[i];
        if ((row.Type == IF_TYPE_PROP_VIRTUAL || row.Type == IF_TYPE_TUNNEL) &&
            row.OperStatus == IfOperStatusUp && alias == row.Alias) found = true;
    }
    FreeMibTable(table);
    return found;
}
}
