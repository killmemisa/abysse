#include "detector.hpp"
#include "clock.hpp"
#include "tray.hpp"
#include <ocidl.h>
#include <cassert>
#include <iostream>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace {
SYSTEMTIME utc(WORD year, WORD month, WORD day, WORD hour, WORD minute) {
    SYSTEMTIME time{};
    time.wYear = year;
    time.wMonth = month;
    time.wDay = day;
    time.wHour = hour;
    time.wMinute = minute;
    return time;
}
SYSTEMTIME in_zone(const DYNAMIC_TIME_ZONE_INFORMATION& zone, const SYSTEMTIME& time) {
    SYSTEMTIME local{};
    assert(abysse::zone_time(&zone, time, local));
    return local;
}
bool is(const SYSTEMTIME& time, WORD year, WORD month, WORD day, WORD hour, WORD minute) {
    return time.wYear == year && time.wMonth == month && time.wDay == day && time.wHour == hour && time.wMinute == minute;
}
}

int main() {
    using namespace abysse;
    Snapshot state{magic, 123, 1000, 1, 3};
    assert(live(state, 1001));
    assert(!live(state, 1000 + lease_ms + 1));
    assert(!live(state, 999));
    for (auto invalid : {0u, 5u, 255u}) { auto copy = state; copy.bars = invalid; assert(!live(copy, 1001)); }
    auto stopped = state; stopped.wifi = 0; assert(!live(stopped, 1001));
    auto crashed = state; crashed.owner_pid = 0; assert(!live(crashed, 1001));
    assert(!live(Snapshot{}, 1001));
    assert(wired_glyph(L'\uE839'));
    for (auto glyph : {L'\uF384', L'\uE709', L'\uEC3F', L'\uE995'}) assert(!wired_glyph(glyph));
    assert(signal_bars(0) == 1 && signal_bars(26) == 2 && signal_bars(51) == 3 && signal_bars(100) == 4);
    SharedState shared{};
    publish(&shared, state);
    assert(live(read(&shared), 1001));
    InterlockedIncrement(&shared.sequence);
    assert(!live(read(&shared), 1001));
    MIB_IF_ROW2 rows[3]{};
    rows[0].Type = IF_TYPE_IEEE80211;
    rows[0].OperStatus = IfOperStatusUp;
    rows[0].MediaConnectState = MediaConnectStateConnected;
    rows[0].InterfaceAndOperStatusFlags.HardwareInterface = TRUE;
    assert(std::string_view(select_uplink(rows, 3).network.state) == "wifi");
    rows[1] = rows[0];
    rows[1].Type = IF_TYPE_PROP_VIRTUAL;
    rows[1].InterfaceAndOperStatusFlags.HardwareInterface = FALSE;
    assert(std::string_view(select_uplink(rows, 3).network.state) == "wifi");
    rows[2] = rows[0];
    rows[2].Type = IF_TYPE_ETHERNET_CSMACD;
    assert(std::string_view(select_uplink(rows, 3).network.state) == "ambiguous");
    rows[2].Type = IF_TYPE_WWANPP;
    assert(std::string_view(select_uplink(rows, 3).network.state) == "ambiguous");
    rows[2].OperStatus = IfOperStatusDown;
    rows[0].OperStatus = IfOperStatusDown;
    assert(std::string_view(select_uplink(rows, 3).network.state) == "offline");

    // The clock runs on the same lease, with a zone and without Wi-Fi.
    Snapshot clock{magic, 123, 1000, 0, 0, 1};
    assert(!clock_live(clock, 1001));
    assert(find_zone(L"Romance Standard Time", clock.zone));
    assert(clock_live(clock, 1001) && !live(clock, 1001));
    assert(!clock_live(clock, 1000 + lease_ms + 1));
    auto no_clock = clock; no_clock.clock = 0; assert(!clock_live(no_clock, 1001));
    auto gone = clock; gone.owner_pid = 0; assert(!clock_live(gone, 1001));
    DYNAMIC_TIME_ZONE_INFORMATION zone{};
    assert(!find_zone(L"No Such Standard Time", zone) && !find_zone(L"", zone));

    // Windows' own rules for the year: daylight time, midnight and the date.
    DYNAMIC_TIME_ZONE_INFORMATION paris{}, pacific{}, india{};
    assert(find_zone(L"Romance Standard Time", paris));
    assert(find_zone(L"Pacific Standard Time", pacific));
    assert(find_zone(L"India Standard Time", india));
    // Paris 2026: summer time from 29 March to 25 October, both at 01:00 UTC.
    assert(is(in_zone(paris, utc(2026, 3, 29, 0, 59)), 2026, 3, 29, 1, 59));
    assert(is(in_zone(paris, utc(2026, 3, 29, 1, 0)), 2026, 3, 29, 3, 0));
    assert(is(in_zone(paris, utc(2026, 10, 25, 0, 59)), 2026, 10, 25, 2, 59));
    assert(is(in_zone(paris, utc(2026, 10, 25, 1, 0)), 2026, 10, 25, 2, 0));
    assert(is(in_zone(paris, utc(2026, 11, 21, 22, 59)), 2026, 11, 21, 23, 59));
    assert(is(in_zone(paris, utc(2026, 11, 21, 23, 0)), 2026, 11, 22, 0, 0));
    // West of Greenwich the date and the year turn later; Pacific summer time from 8 March 2026.
    assert(is(in_zone(pacific, utc(2026, 1, 1, 7, 59)), 2025, 12, 31, 23, 59));
    assert(is(in_zone(pacific, utc(2026, 1, 1, 8, 0)), 2026, 1, 1, 0, 0));
    assert(is(in_zone(pacific, utc(2026, 3, 8, 9, 59)), 2026, 3, 8, 1, 59));
    assert(is(in_zone(pacific, utc(2026, 3, 8, 10, 0)), 2026, 3, 8, 3, 0));
    // A half-hour zone turns the date at half past.
    assert(is(in_zone(india, utc(2026, 11, 21, 18, 29)), 2026, 11, 21, 23, 59));
    assert(is(in_zone(india, utc(2026, 11, 21, 18, 30)), 2026, 11, 22, 0, 0));

    // The taskbar's own text tells the format; direction marks and narrow spaces do not count.
    assert(comparable(L"\u200E14:32\u200F") == L"14:32" && comparable(L"2:32\u202FPM") == L"2:32 PM");
    SYSTEMTIME now{};
    GetLocalTime(&now);
    const auto minutes = format_time(now, TimeFormat::minutes), seconds = format_time(now, TimeFormat::seconds),
               today = format_date(now);
    assert(!minutes.empty() && !seconds.empty() && !today.empty());
    assert(time_format(minutes, now) == TimeFormat::minutes);
    assert(time_format(L"\u200E" + minutes, now) == TimeFormat::minutes);
    assert(time_format(format_time(shifted(now, -60), TimeFormat::minutes), now) == TimeFormat::minutes);
    assert(time_format(format_time(shifted(now, 60), TimeFormat::minutes), now) == TimeFormat::minutes);
    assert(seconds == minutes || time_format(seconds, now) == TimeFormat::seconds);
    assert(time_format(format_time(shifted(now, -3 * 3600), TimeFormat::minutes), now) == TimeFormat::unknown);
    assert(time_format(L"", now) == TimeFormat::unknown);
    // The person's own short pattern (LOCALE_SSHORTTIME) is a format of its own, written as it reads.
    assert(!short_time_pattern().empty() && !format_time(now, TimeFormat::pattern).empty());
    assert(time_format(format_time(now, TimeFormat::pattern), now) != TimeFormat::unknown);
    assert(format_time(now, TimeFormat::unknown).empty());
    assert(date_matches(today, now) && date_matches(L"\u200E" + today, now));
    assert(!date_matches(format_date(shifted(now, 3 * 86400)), now) && !date_matches(L"", now));
    SYSTEMTIME before_midnight = now;
    before_midnight.wHour = 23;
    before_midnight.wMinute = 59;
    before_midnight.wSecond = 30;
    assert(date_matches(format_date(shifted(before_midnight, 60)), before_midnight));
    // 22621 leaves a U+0000 after the date; no control or format character counts.
    const std::wstring nul(1, L'\0');
    assert(comparable(today + nul) == comparable(today) && date_matches(today + nul, now));
    for (const wchar_t mark : {wchar_t(0x200B), wchar_t(0x00AD), wchar_t(0x061C), wchar_t(0x2060), wchar_t(0xFEFF),
             wchar_t(0x0085)}) {
        assert(date_matches(std::wstring(1, mark) + today + std::wstring(1, mark), now));
    }
    assert(comparable(L"14" + std::wstring(1, wchar_t(0x00A0)) + L"32") == L"14 32");

    // Frames from the application: Wi-Fi needs the TUN interface, the clock a zone key.
    Frame frame;
    assert(parse_frame("1\tAbysse\tRomance Standard Time", frame) && frame.wifi && frame.alias == L"Abysse" &&
        frame.zone == L"Romance Standard Time");
    assert(parse_frame("0\tAbysse\tRomance Standard Time", frame) && !frame.wifi && frame.alias.empty() &&
        frame.zone == L"Romance Standard Time");
    assert(parse_frame("0\t\t", frame) && !frame.wifi && frame.zone.empty());
    assert(parse_frame("1\t\t", frame) && !frame.wifi);
    for (const char* invalid : {"", "1", "1\tAbysse", "2\tAbysse\t", "1\tAbysse\tzone\textra", "1\t\xff\t"}) {
        assert(!parse_frame(invalid, frame) && !frame.wifi && frame.zone.empty());
    }
    assert(parse_frame("0\t\t" + std::string(zone_key_capacity - 1, 'z'), frame));
    assert(!parse_frame("0\t\t" + std::string(zone_key_capacity, 'z'), frame));

    // Tray icons by their ancestors: 22621 nests the glyph in an AdaptiveTextBlock below the content's
    // Grid, inside AccentButton or OmniButton*; earlier builds had a direct Grid inside IconView.
    const std::wstring grid = L"Windows.UI.Xaml.Controls.Grid";
    std::vector<std::wstring> chain{L"SystemTray.AdaptiveTextBlock", grid, L"SystemTray.TextIconContent",
        L"Windows.UI.Xaml.Controls.ContentPresenter", grid, L"SystemTray.AccentButton"};
    assert(tray_grid(chain) == 1);
    chain.back() = L"SystemTray.OmniButtonRight";
    assert(tray_grid(chain) == 1);
    assert(tray_grid({grid, L"SystemTray.TextIconContent", L"SystemTray.IconView"}) == 0);
    assert(tray_grid({grid, L"SystemTray.TextIconContent", grid}) == -1);
    assert(tray_grid({grid, L"SystemTray.AccentButton"}) == -1);
    assert(tray_grid({L"SystemTray.AdaptiveTextBlock", L"SystemTray.TextIconContent", L"SystemTray.AccentButton"}) == -1);
    std::vector<std::wstring> deep{grid, L"SystemTray.TextIconContent"};
    deep.resize(30, grid);
    deep.push_back(L"SystemTray.SystemTrayFrame");
    assert(tray_grid(deep) == 0);
    assert(short_class(grid) == L"Grid" && short_class(L"SystemTray.Stack") == L"SystemTray.Stack");

    // What Explorer could not draw reaches the log as plain ASCII JSON, from one slot per thread.
    const std::string slash(1, '\\');
    const std::wstring raw = L"0:45 \"a" + std::wstring(1, L'\\') + L"b\"\n" + std::wstring(1, wchar_t(0x200E));
    assert(json_text(raw) == "0:45 " + slash + "\"a" + slash + slash + "b" + slash + "\"" + slash + "u000a" + slash + "u200e");
    auto reports = std::make_unique<SharedState>();
    auto slot = report_slot(reports.get(), 7);
    assert(slot && report_slot(reports.get(), 7) == slot && report_slot(reports.get(), 8) != slot);
    write_report(slot, L"clock", std::wstring(icon_report_size + 10, L'x'), 1234);
    std::wstring clock_text, icon_text;
    uint64_t updated = 0;
    assert(read_report(slot, clock_text, icon_text, updated) && clock_text == L"clock" &&
        icon_text.size() == icon_report_size - 1 && updated == 1234);
    for (DWORD thread = 9; thread < 20; ++thread) report_slot(reports.get(), thread);
    assert(!report_slot(reports.get(), 21));

    // A named section lives while a handle names it. The module keeps its handle, so a helper that
    // starts again opens the same section and finds the Explorer it attached to before.
    const std::wstring name = L"Local\\Abysse.TaskbarModule.Test." + std::to_wstring(GetCurrentProcessId());
    const auto create = [&name] {
        SetLastError(0);
        return CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, sizeof(SharedState), name.c_str());
    };
    HANDLE helper = create();
    assert(helper && GetLastError() != ERROR_ALREADY_EXISTS);
    HANDLE kept = nullptr;
    SharedState* module = attach_shared(name.c_str(), kept);
    assert(module && kept);
    InterlockedExchange(&module->explorer_pid, 4321);
    CloseHandle(helper);
    HANDLE again = create();
    assert(again && GetLastError() == ERROR_ALREADY_EXISTS);
    auto* seen = static_cast<SharedState*>(MapViewOfFile(again, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SharedState)));
    assert(seen && seen->explorer_pid == 4321);
    UnmapViewOfFile(seen);
    CloseHandle(again);
    // Without that handle the name goes with the helper's, and the next helper gets an empty section.
    UnmapViewOfFile(module);
    CloseHandle(kept);
    HANDLE fresh = create();
    assert(fresh && GetLastError() != ERROR_ALREADY_EXISTS);
    CloseHandle(fresh);

    // Exercise the actual DLL exports and COM factory without SetSite or Explorer attachment.
    wchar_t executable[32768];
    assert(GetModuleFileNameW(nullptr, executable, ARRAYSIZE(executable)));
    auto dll = std::filesystem::path(executable).parent_path() / L"abysse-network-icon.dll";
    HMODULE library = LoadLibraryExW(dll.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    assert(library);
    auto factory_fn = reinterpret_cast<decltype(&DllGetClassObject)>(GetProcAddress(library, "DllGetClassObject"));
    assert(factory_fn);
    IClassFactory* factory = nullptr;
    assert(SUCCEEDED(factory_fn(tap_clsid, __uuidof(IClassFactory), reinterpret_cast<void**>(&factory))));
    IObjectWithSite* tap = nullptr;
    assert(SUCCEEDED(factory->CreateInstance(nullptr, __uuidof(IObjectWithSite), reinterpret_cast<void**>(&tap))));
    assert(tap->SetSite(nullptr) == S_OK);
    tap->Release();
    factory->Release();
    FreeLibrary(library);
    std::cout << "Network icon and clock lease, uplink, glyph, zone time, format, frame, tray, report, invisible characters, section lifetime, IPC and COM activation tests passed\n";
}
