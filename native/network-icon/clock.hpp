#pragma once
#include "protocol.hpp"
#include <string>
#include <string_view>

namespace abysse {
inline bool find_zone(std::wstring_view key, DYNAMIC_TIME_ZONE_INFORMATION& zone) {
    if (key.empty() || key.size() >= zone_key_capacity) return false;
    for (DWORD index = 0;; ++index) {
        DYNAMIC_TIME_ZONE_INFORMATION entry{};
        if (EnumDynamicTimeZoneInformation(index, &entry) != ERROR_SUCCESS) return false;
        if (key == entry.TimeZoneKeyName) {
            zone = entry;
            return true;
        }
    }
}

// Windows applies the zone's own rules for that year, so daylight time needs no table of ours.
inline bool zone_time(const DYNAMIC_TIME_ZONE_INFORMATION* zone, const SYSTEMTIME& utc, SYSTEMTIME& local) {
    return SystemTimeToTzSpecificLocalTimeEx(zone, &utc, &local) != FALSE;
}

inline SYSTEMTIME shifted(const SYSTEMTIME& time, int64_t seconds) {
    SYSTEMTIME result = time;
    FILETIME file{};
    if (!SystemTimeToFileTime(&time, &file)) return result;
    ULARGE_INTEGER value{};
    value.LowPart = file.dwLowDateTime;
    value.HighPart = file.dwHighDateTime;
    value.QuadPart += static_cast<ULONGLONG>(seconds * 10'000'000LL);
    file.dwLowDateTime = value.LowPart;
    file.dwHighDateTime = value.HighPart;
    if (!FileTimeToSystemTime(&file, &result)) return time;
    return result;
}

// How the taskbar writes its time: the long format without seconds (TIME_NOSECONDS), the person's
// own short time pattern (LOCALE_SSHORTTIME, which TIME_NOSECONDS need not follow), or with seconds.
enum class TimeFormat { unknown, minutes, pattern, seconds };

inline std::wstring short_time_pattern() {
    wchar_t pattern[80];
    const int size = GetLocaleInfoEx(LOCALE_NAME_USER_DEFAULT, LOCALE_SSHORTTIME, pattern, ARRAYSIZE(pattern));
    return size > 1 ? std::wstring(pattern, static_cast<size_t>(size - 1)) : std::wstring();
}
inline std::wstring format_time(const SYSTEMTIME& time, TimeFormat format) {
    std::wstring pattern;
    if (format == TimeFormat::pattern && (pattern = short_time_pattern()).empty()) return {};
    if (format == TimeFormat::unknown) return {};
    wchar_t text[128];
    const int size = GetTimeFormatEx(LOCALE_NAME_USER_DEFAULT, format == TimeFormat::minutes ? TIME_NOSECONDS : 0, &time,
        pattern.empty() ? nullptr : pattern.c_str(), text, ARRAYSIZE(text));
    return size > 1 ? std::wstring(text, static_cast<size_t>(size - 1)) : std::wstring();
}
inline std::wstring format_date(const SYSTEMTIME& time) {
    wchar_t text[128];
    const int size = GetDateFormatEx(LOCALE_NAME_USER_DEFAULT, DATE_SHORTDATE, &time, nullptr, text, ARRAYSIZE(text), nullptr);
    return size > 1 ? std::wstring(text, static_cast<size_t>(size - 1)) : std::wstring();
}

// Control characters (Cc) and format marks (Cf), which nobody sees: 22621 leaves a U+0000 after the date.
inline bool invisible(wchar_t c) {
    return c < 0x20 || (c >= 0x7F && c <= 0x9F) || c == 0x00AD || c == 0x061C || (c >= 0x200B && c <= 0x200F) ||
        (c >= 0x202A && c <= 0x202E) || (c >= 0x2060 && c <= 0x206F) || c == 0xFEFF;
}

// The taskbar may carry invisible characters or other spaces than the formatting functions write.
inline std::wstring comparable(std::wstring_view text) {
    std::wstring result;
    for (const wchar_t c : text) {
        if (invisible(c)) continue;
        result.push_back(c == 0x00A0 || c == 0x202F ? L' ' : c);
    }
    return result;
}

// Which format the taskbar's own time line uses, judged against the local time a step either way,
// since the two clocks turn over the minute (or the second) at slightly different moments.
inline TimeFormat time_format(std::wstring_view shown, const SYSTEMTIME& local) {
    const auto text = comparable(shown);
    if (text.empty()) return TimeFormat::unknown;
    for (const auto format : {TimeFormat::minutes, TimeFormat::pattern}) {
        for (const int64_t step : {0, -60, 60}) {
            if (text == comparable(format_time(shifted(local, step), format))) return format;
        }
    }
    for (const int64_t step : {0, -1, 1, -2}) {
        if (text == comparable(format_time(shifted(local, step), TimeFormat::seconds))) return TimeFormat::seconds;
    }
    return TimeFormat::unknown;
}
inline bool date_matches(std::wstring_view shown, const SYSTEMTIME& local) {
    const auto text = comparable(shown);
    if (text.empty()) return false;
    for (const int64_t step : {0, -60, 60}) {
        if (text == comparable(format_date(shifted(local, step)))) return true;
    }
    return false;
}
}
