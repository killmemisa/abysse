#pragma once
#include <string>
#include <string_view>
#include <vector>

namespace abysse {
// Containers a tray icon sits in. Early Windows 11 used IconView; 22621 has NormalButton,
// AccentButton and OmniButton, OmniButtonLeft or OmniButtonRight, inside Stack and SystemTrayFrame.
inline bool tray_container(std::wstring_view name) {
    return name == L"SystemTray.SystemTrayFrame" || name == L"SystemTray.IconView" || name == L"SystemTray.Stack" ||
        name == L"SystemTray.NormalButton" || name == L"SystemTray.AccentButton" ||
        name.starts_with(L"SystemTray.OmniButton");
}

// `classes` are the runtime classes from a tray text's parent upwards. Returns the index of the Grid
// its overlay goes into, the nearest one below SystemTray.TextIconContent, when a tray container
// holds that content; -1 when this is no tray icon we know.
inline int tray_grid(const std::vector<std::wstring>& classes) {
    int grid = -1;
    for (size_t index = 0; index < classes.size(); ++index) {
        if (classes[index] == L"SystemTray.TextIconContent") {
            if (grid < 0) return -1;
            for (size_t above = index + 1; above < classes.size(); ++above) {
                if (tray_container(classes[above])) return grid;
            }
            return -1;
        }
        if (grid < 0 && classes[index] == L"Windows.UI.Xaml.Controls.Grid") grid = static_cast<int>(index);
    }
    return -1;
}

// A class name as the log shows it: the XAML controls namespace left out.
inline std::wstring short_class(std::wstring_view name) {
    constexpr std::wstring_view controls = L"Windows.UI.Xaml.Controls.";
    if (name.starts_with(controls)) name.remove_prefix(controls.size());
    return std::wstring(name);
}
}
