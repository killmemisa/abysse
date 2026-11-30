#pragma once
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstdint>
#include <algorithm>
#include <cwchar>
#include <optional>
#include <string>
#include <string_view>

namespace abysse {
// A DLL already loaded in Explorer keeps its mapping until Explorer exits: a new layout, or a new way
// of holding the section, needs new names. The v2 and v3 DLLs closed their handle (see attach_shared).
inline constexpr wchar_t mapping_name[] = L"Local\\Abysse.TaskbarModule.v4";
inline constexpr wchar_t mutex_name[] = L"Local\\Abysse.TaskbarModule.Owner.v4";
inline constexpr CLSID tap_clsid = {0x6b4b3b28, 0x921b, 0x442b, {0xb1, 0x92, 0x6c, 0xb2, 0x4c, 0x3a, 0x7d, 0xa1}};
inline constexpr uint32_t magic = 0x414e4934;
inline constexpr uint64_t lease_ms = 5000;
inline constexpr size_t zone_key_capacity = sizeof(DYNAMIC_TIME_ZONE_INFORMATION::TimeZoneKeyName) / sizeof(WCHAR);
inline constexpr size_t report_slots = 4;
inline constexpr size_t clock_report_size = 768;
inline constexpr size_t icon_report_size = 3072;

// What one Explorer UI thread sees but could not draw, for the log. Each thread writes its own slot,
// so two taskbars on two threads never overwrite each other.
struct Report {
    volatile LONG sequence;
    volatile LONG thread;
    uint64_t updated;
    wchar_t clock[clock_report_size];
    wchar_t icon[icon_report_size];
};

struct Snapshot {
    uint32_t magic_value = magic;
    uint32_t owner_pid = 0;
    uint64_t heartbeat = 0;
    uint32_t wifi = 0;
    uint32_t bars = 0;
    uint32_t clock = 0;
    uint32_t reserved = 0;
    DYNAMIC_TIME_ZONE_INFORMATION zone{};
};
struct SharedState {
    volatile LONG sequence;
    Snapshot snapshot;
    volatile LONG explorer_pid;
    volatile LONG targets;
    volatile LONG applied;
    volatile LONG error;
    volatile LONG clock_targets;
    volatile LONG clock_applied;
    volatile LONG clock_mismatched;
    Report reports[report_slots];
};

// Opens the helper's section for Explorer and keeps the handle in `section` for good. A named section
// lives only while some handle names it: with the helper's handle alone, a restarted helper made a
// fresh section that the module, already loaded, never opened again.
inline SharedState* attach_shared(const wchar_t* name, HANDLE& section) {
    section = OpenFileMappingW(FILE_MAP_ALL_ACCESS, FALSE, name);
    if (!section) return nullptr;
    auto view = static_cast<SharedState*>(MapViewOfFile(section, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(SharedState)));
    if (!view) {
        const DWORD error = GetLastError();
        CloseHandle(section);
        section = nullptr;
        SetLastError(error);
    }
    return view;
}

// The slot this thread writes, claimed on its first report; nullptr once every slot is taken.
inline Report* report_slot(SharedState* shared, DWORD thread) {
    for (auto& slot : shared->reports) {
        if (static_cast<DWORD>(slot.thread) == thread) return &slot;
    }
    for (auto& slot : shared->reports) {
        if (InterlockedCompareExchange(&slot.thread, static_cast<LONG>(thread), 0) == 0) return &slot;
    }
    return nullptr;
}
inline void copy_text(wchar_t* to, size_t size, std::wstring_view from) {
    const size_t length = std::min(from.size(), size - 1);
    std::copy_n(from.data(), length, to);
    to[length] = L'\0';
}
inline void write_report(Report* slot, std::wstring_view clock, std::wstring_view icon, uint64_t now) {
    InterlockedIncrement(&slot->sequence);
    MemoryBarrier();
    copy_text(slot->clock, clock_report_size, clock);
    copy_text(slot->icon, icon_report_size, icon);
    slot->updated = now;
    MemoryBarrier();
    InterlockedIncrement(&slot->sequence);
}
inline bool read_report(const Report* slot, std::wstring& clock, std::wstring& icon, uint64_t& updated) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        const LONG before = InterlockedCompareExchange(const_cast<volatile LONG*>(&slot->sequence), 0, 0);
        if (before & 1) continue;
        MemoryBarrier();
        clock.assign(slot->clock, wcsnlen(slot->clock, clock_report_size));
        icon.assign(slot->icon, wcsnlen(slot->icon, icon_report_size));
        updated = slot->updated;
        MemoryBarrier();
        if (before == InterlockedCompareExchange(const_cast<volatile LONG*>(&slot->sequence), 0, 0)) return true;
    }
    return false;
}

// A JSON string of plain ASCII: anything else as \uXXXX, so marks such as U+200E stay visible in the log.
inline std::string json_text(std::wstring_view text) {
    static constexpr char digits[] = "0123456789abcdef";
    std::string result;
    for (const wchar_t c : text) {
        if (c == L'"' || c == L'\\') {
            result += '\\';
            result += static_cast<char>(c);
        } else if (c >= 0x20 && c < 0x7f) {
            result += static_cast<char>(c);
        } else {
            result += "\\u";
            for (int shift = 12; shift >= 0; shift -= 4) result += digits[(c >> shift) & 0xf];
        }
    }
    return result;
}

inline bool leased(const Snapshot& state, uint64_t now) {
    return state.magic_value == magic && state.owner_pid != 0 && state.heartbeat <= now && now - state.heartbeat <= lease_ms;
}
inline bool live(const Snapshot& state, uint64_t now) {
    return leased(state, now) && state.wifi == 1 && state.bars >= 1 && state.bars <= 4;
}
inline bool clock_live(const Snapshot& state, uint64_t now) {
    return leased(state, now) && state.clock == 1 && state.zone.TimeZoneKeyName[0] != L'\0';
}
inline bool wired_glyph(wchar_t glyph) { return glyph == L'\uE7F4' || glyph == L'\uE839'; }
inline wchar_t wifi_glyph(uint32_t bars) { return static_cast<wchar_t>(0xEC3B + std::clamp(bars, 1u, 4u)); }
inline uint32_t signal_bars(uint32_t quality) { return std::clamp((quality + 24) / 25, 1u, 4u); }
inline void publish(SharedState* shared, const Snapshot& state) {
    InterlockedIncrement(&shared->sequence);
    shared->snapshot = state;
    MemoryBarrier();
    InterlockedIncrement(&shared->sequence);
}
inline Snapshot read(SharedState* shared) {
    for (int attempt = 0; attempt < 3; ++attempt) {
        LONG before = InterlockedCompareExchange(&shared->sequence, 0, 0);
        if (before & 1) continue;
        auto state = shared->snapshot;
        MemoryBarrier();
        if (before == InterlockedCompareExchange(&shared->sequence, 0, 0)) return state;
    }
    return {};
}

inline std::optional<std::wstring> widen(std::string_view text) {
    if (text.empty()) return std::wstring();
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), static_cast<int>(text.size()), nullptr, 0);
    if (size <= 0) return std::nullopt;
    std::wstring result(static_cast<size_t>(size), L'\0');
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text.data(), static_cast<int>(text.size()), result.data(), size);
    return result;
}

// One line from the application: "<0|1>\t<TUN interface>\t<Windows time zone key>". The clock is
// off with an empty key. A line that does not parse turns both features off.
struct Frame {
    bool wifi = false;
    std::wstring alias;
    std::wstring zone;
};
inline bool parse_frame(std::string_view line, Frame& frame) {
    frame = {};
    if (line.size() > 512 || line.find('\0') != std::string_view::npos) return false;
    const auto first = line.find('\t');
    const auto second = first == std::string_view::npos ? first : line.find('\t', first + 1);
    if (second == std::string_view::npos || line.find('\t', second + 1) != std::string_view::npos) return false;
    const auto flag = line.substr(0, first);
    if (flag != "0" && flag != "1") return false;
    auto alias = widen(line.substr(first + 1, second - first - 1));
    auto zone = widen(line.substr(second + 1));
    if (!alias || !zone || alias->size() > 255 || zone->size() >= zone_key_capacity) return false;
    frame.wifi = flag == "1" && !alias->empty();
    if (frame.wifi) frame.alias = std::move(*alias);
    frame.zone = std::move(*zone);
    return true;
}
}
