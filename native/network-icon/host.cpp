#include "detector.hpp"
#include "clock.hpp"
#include <sddl.h>
#include <xamlom.h>
#include <winternl.h>
#include <filesystem>
#include <iostream>
#include <fstream>
#include <string>
#include <string_view>

namespace fs = std::filesystem;
namespace {
struct Handle {
    HANDLE value = nullptr;
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};
struct Mapping {
    abysse::SharedState* value = nullptr;
    ~Mapping() { if (value) UnmapViewOfFile(value); }
};
struct Descriptor {
    PSECURITY_DESCRIPTOR value = nullptr;
    ~Descriptor() { if (value) LocalFree(value); }
};
std::wstring user_sid(HANDLE process) {
    Handle token;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token.value)) return {};
    DWORD size = 0;
    GetTokenInformation(token.value, TokenUser, nullptr, 0, &size);
    std::vector<BYTE> data(size);
    if (!GetTokenInformation(token.value, TokenUser, data.data(), size, &size)) return {};
    LPWSTR value = nullptr;
    if (!ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &value)) return {};
    std::wstring sid(value);
    LocalFree(value);
    return sid;
}
std::wstring process_path(HANDLE process) {
    wchar_t path[32768];
    DWORD size = ARRAYSIZE(path);
    if (!QueryFullProcessImageNameW(process, 0, path, &size)) return {};
    return {path, size};
}
DWORD explorer_pid() {
    DWORD pid = 0, session = 0, own_session = 0;
    HWND taskbar = FindWindowW(L"Shell_TrayWnd", nullptr);
    if (!taskbar || !GetWindowThreadProcessId(taskbar, &pid)) return 0;
    Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
    if (!process.value || !ProcessIdToSessionId(pid, &session) ||
        !ProcessIdToSessionId(GetCurrentProcessId(), &own_session) || session != own_session) return 0;
    wchar_t windows[32768];
    UINT size = GetWindowsDirectoryW(windows, ARRAYSIZE(windows));
    if (!size || size >= ARRAYSIZE(windows)) return 0;
    auto expected = (fs::path(windows) / L"explorer.exe").wstring();
    if (_wcsicmp(expected.c_str(), process_path(process.value).c_str()) != 0 ||
        user_sid(process.value) != user_sid(GetCurrentProcess())) return 0;
    return pid;
}
HRESULT attach(DWORD pid, const fs::path& dll) {
    HMODULE xaml = LoadLibraryExW(L"Windows.UI.Xaml.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!xaml) return HRESULT_FROM_WIN32(GetLastError());
    auto initialize = reinterpret_cast<decltype(&InitializeXamlDiagnosticsEx)>(GetProcAddress(xaml, "InitializeXamlDiagnosticsEx"));
    HRESULT result = HRESULT_FROM_WIN32(ERROR_PROC_NOT_FOUND);
    if (initialize) {
        for (int i = 1; i <= 64; ++i) {
            auto connection = L"VisualDiagConnection" + std::to_wstring(i);
            result = initialize(connection.c_str(), pid, L"", dll.c_str(), abysse::tap_clsid, nullptr);
            if (result != HRESULT_FROM_WIN32(ERROR_NOT_FOUND)) break;
        }
    }
    FreeLibrary(xaml);
    return result;
}
bool supported_windows() {
    using RtlVersion = LONG(WINAPI*)(PRTL_OSVERSIONINFOW);
    auto query = reinterpret_cast<RtlVersion>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "RtlGetVersion"));
    RTL_OSVERSIONINFOW info{sizeof(info)};
    return query && query(&info) == 0 && info.dwBuildNumber >= 22000 && info.dwBuildNumber <= 26200;
}
void report(const char* state, const char* clock, LONG error = 0, std::wstring_view clock_detail = {},
    std::wstring_view icon_detail = {}) {
    std::cout << "{\"state\":\"" << state << "\",\"error\":" << error << ",\"clock\":\"" << clock << "\"";
    if (!clock_detail.empty()) std::cout << ",\"clock_detail\":\"" << abysse::json_text(clock_detail) << "\"";
    if (!icon_detail.empty()) std::cout << ",\"icon_detail\":\"" << abysse::json_text(icon_detail) << "\"";
    std::cout << "}" << std::endl;
}
// What the Explorer threads that wrote lately could not draw, joined across threads.
void read_details(const abysse::SharedState* shared, uint64_t now, std::wstring& clock, std::wstring& icon) {
    clock.clear();
    icon.clear();
    for (const auto& slot : shared->reports) {
        std::wstring slot_clock, slot_icon;
        uint64_t updated = 0;
        if (!slot.thread || !abysse::read_report(&slot, slot_clock, slot_icon, updated)) continue;
        if (now > updated && now - updated > abysse::lease_ms) continue;
        if (!slot_clock.empty()) clock += (clock.empty() ? L"" : L" | ") + slot_clock;
        if (!slot_icon.empty()) icon += (icon.empty() ? L"" : L" | ") + slot_icon;
    }
}
}

int wmain(int argc, wchar_t** argv) {
    // This path only reads network state; it never loads the Explorer module.
    if (argc == 2 && wcscmp(argv[1], L"--probe") == 0) {
        auto network = abysse::detect_network();
        std::cout << "{\"state\":\"" << network.state << "\",\"bars\":" << network.bars
            << ",\"supported\":" << (supported_windows() ? "true" : "false") << "}" << std::endl;
        return 0;
    }
    if (argc != 3 || wcscmp(argv[1], L"--owner") != 0) return 2;
    wchar_t* end = nullptr;
    DWORD owner_pid = wcstoul(argv[2], &end, 10);
    if (!owner_pid || !end || *end) return 2;
    Handle owner{OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, owner_pid)};
    if (!owner.value || user_sid(owner.value) != user_sid(GetCurrentProcess())) return 3;
    const auto owner_name = fs::path(process_path(owner.value)).filename();
    if (_wcsicmp(owner_name.c_str(), L"abysse.exe") != 0 && _wcsicmp(owner_name.c_str(), L"abysse-alpha.exe") != 0) return 3;
    if (!supported_windows()) { report("unsupported_windows", "unsupported_windows"); return 4; }
    wchar_t image[32768];
    DWORD length = GetModuleFileNameW(nullptr, image, ARRAYSIZE(image));
    if (!length || length >= ARRAYSIZE(image)) return 5;
    std::ifstream manifest(fs::path(image).parent_path() / L"network-icon.module");
    std::string module;
    std::getline(manifest, module);
    const std::string prefix = "abysse-network-icon-";
    if (module.size() != prefix.size() + 16 + 4 || !module.starts_with(prefix) || !module.ends_with(".dll") ||
        module.substr(prefix.size(), 16).find_first_not_of("0123456789abcdef") != std::string::npos) {
        report("module_missing", "module_missing"); return 5;
    }
    const auto dll = fs::path(image).parent_path() / module;
    if (!fs::is_regular_file(dll)) { report("module_missing", "module_missing"); return 5; }

    Descriptor descriptor;
    auto sid = user_sid(GetCurrentProcess());
    auto sddl = L"D:P(A;;GA;;;SY)(A;;GA;;;" + sid + L")S:(ML;;NW;;;ME)";
    if (sid.empty() || !ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.c_str(), SDDL_REVISION_1, &descriptor.value, nullptr)) return 6;
    SECURITY_ATTRIBUTES security{sizeof(security), descriptor.value, FALSE};
    Handle singleton{CreateMutexW(&security, TRUE, abysse::mutex_name)};
    if (!singleton.value || GetLastError() == ERROR_ALREADY_EXISTS) { report("already_running", "already_running"); return 7; }
    Handle mapping{CreateFileMappingW(INVALID_HANDLE_VALUE, &security, PAGE_READWRITE, 0, sizeof(abysse::SharedState), abysse::mapping_name)};
    if (!mapping.value) return 8;
    Mapping shared{static_cast<abysse::SharedState*>(MapViewOfFile(mapping.value, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(abysse::SharedState)))};
    if (!shared.value) return 8;
    // A previous helper may have died between sequence increments.
    InterlockedExchange(&shared.value->sequence, 0);
    abysse::publish(shared.value, {});
    const HRESULT apartment = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(apartment)) { report("attach_failed", "attach_failed", apartment); return 9; }
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    abysse::Frame frame;
    bool framed = false;
    uint64_t input_time = 0;
    std::wstring zone_key;
    DYNAMIC_TIME_ZONE_INFORMATION zone{};
    bool zone_known = false;
    std::string pending;
    DWORD attempted_pid = 0;
    HRESULT attach_result = S_OK;
    uint64_t attached_at = 0;
    std::string last, last_clock;
    std::wstring clock_detail, icon_detail, last_clock_detail, last_icon_detail;
    uint64_t changed_at = 0, detailed_at = 0;
    while (WaitForSingleObject(owner.value, 0) == WAIT_TIMEOUT) {
        DWORD available = 0;
        if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr)) break;
        if (available) {
            char buffer[512];
            DWORD received = 0;
            if (!ReadFile(input, buffer, std::min<DWORD>(available, sizeof(buffer)), &received, nullptr)) break;
            pending.append(buffer, received);
            if (pending.size() > 1024) break;
            size_t newline;
            while ((newline = pending.find('\n')) != std::string::npos) {
                framed = abysse::parse_frame(std::string_view(pending).substr(0, newline), frame);
                pending.erase(0, newline + 1);
                input_time = GetTickCount64();
            }
        }
        const auto now = GetTickCount64();
        const bool fresh = framed && now - input_time <= abysse::lease_ms;
        const bool wanted = fresh && frame.wifi && abysse::tun_present(frame.alias);
        auto network = wanted ? abysse::detect_network() : abysse::Network{"waiting_tun"};
        const bool wifi = std::string_view(network.state) == "wifi";
        // The clock does not depend on the VPN: it runs whenever a zone Windows knows is chosen.
        const bool clock_wanted = fresh && !frame.zone.empty();
        if (clock_wanted && frame.zone != zone_key) {
            zone_key = frame.zone;
            zone_known = abysse::find_zone(zone_key, zone);
        }
        const bool clock = clock_wanted && zone_known;
        DWORD pid = explorer_pid();
        // One diagnostics attachment per Explorer lifetime, not on each polling tick.
        if ((wifi || clock) && pid && pid != attempted_pid) {
            attempted_pid = pid;
            attached_at = now;
            if (static_cast<DWORD>(shared.value->explorer_pid) != pid) {
                InterlockedExchange(&shared.value->targets, 0);
                InterlockedExchange(&shared.value->applied, 0);
                InterlockedExchange(&shared.value->clock_targets, 0);
                InterlockedExchange(&shared.value->clock_applied, 0);
                InterlockedExchange(&shared.value->clock_mismatched, 0);
                InterlockedExchange(&shared.value->error, 0);
                attach_result = attach(pid, dll);
            }
        }
        abysse::Snapshot snapshot{abysse::magic, owner_pid, GetTickCount64(), wifi ? 1u : 0u, network.bars, clock ? 1u : 0u};
        if (clock) snapshot.zone = zone;
        abysse::publish(shared.value, snapshot);
        const bool settled = attached_at && now - attached_at > 10000;
        const char* state = network.state;
        if (wanted && !pid) state = "waiting_explorer";
        else if (wanted && FAILED(attach_result)) state = "attach_failed";
        else if (wanted && shared.value->error) state = "module_error";
        else if (wifi && settled && shared.value->targets == 0) state = "layout_unsupported";
        else if (wifi) state = shared.value->applied > 0 ? "active" : "waiting_icon";
        const char* clock_state = "disabled";
        if (clock_wanted && !zone_known) clock_state = "zone_unknown";
        else if (clock && !pid) clock_state = "waiting_explorer";
        else if (clock && FAILED(attach_result)) clock_state = "attach_failed";
        else if (clock && shared.value->error) clock_state = "module_error";
        else if (clock && shared.value->clock_applied > 0) clock_state = "active";
        else if (clock && shared.value->clock_mismatched > 0) clock_state = "format_unsupported";
        else if (clock && settled && shared.value->clock_targets == 0) clock_state = "layout_unsupported";
        else if (clock) clock_state = "waiting_clock";
        const bool changed = last != state || last_clock != clock_state;
        if (changed) changed_at = now;
        read_details(shared.value, now, clock_detail, icon_detail);
        // Details follow a change of state; otherwise at most every ten minutes, since the clock's
        // own text turns every minute. A thread may write its details a tick after the counters.
        const bool detailed = (clock_detail != last_clock_detail || icon_detail != last_icon_detail) &&
            (now - changed_at < 15000 || now - detailed_at >= 600000);
        if (changed || detailed) {
            report(state, clock_state, FAILED(attach_result) ? attach_result : shared.value->error, clock_detail,
                icon_detail);
            last = state;
            last_clock = clock_state;
            last_clock_detail = clock_detail;
            last_icon_detail = icon_detail;
            detailed_at = now;
        }
        Sleep(1000);
    }
    abysse::publish(shared.value, {});
    // Give the UI timer time to restore the native glyph before closing the helper.
    Sleep(1200);
    CoUninitialize();
    return 0;
}
