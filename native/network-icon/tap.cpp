#include "protocol.hpp"
#include "clock.hpp"
#include "tray.hpp"
#include <ocidl.h>
#include <xamlom.h>
#undef GetCurrentTime
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.UI.Core.h>
#include <winrt/Windows.UI.Xaml.h>
#include <winrt/Windows.UI.Xaml.Controls.h>
#include <winrt/Windows.UI.Xaml.Documents.h>
#include <winrt/Windows.UI.Xaml.Media.h>
#include <winrt/Windows.UI.Xaml.Data.h>
#include <winrt/Windows.UI.Xaml.Automation.h>
#include <winrt/Windows.UI.Xaml.Automation.Peers.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <algorithm>
#include <vector>
#include <memory>
#include <mutex>
#include <cwchar>

using namespace winrt::Windows::UI::Xaml;
using namespace winrt::Windows::UI::Xaml::Controls;
using namespace winrt::Windows::Foundation;

namespace {
abysse::SharedState* shared = nullptr;
// Never closed: it keeps the section's name alive for every helper started while Explorer runs.
HANDLE section = nullptr;
HMODULE pinned = nullptr;
std::once_flag initialized;

void append_inlines(Documents::InlineCollection const& inlines, std::wstring& text, int depth) {
    if (depth > 4) return;
    for (auto const& item : inlines) {
        if (auto run = item.try_as<Documents::Run>()) text += std::wstring_view(run.Text());
        else if (auto span = item.try_as<Documents::Span>()) append_inlines(span.Inlines(), text, depth + 1);
        else if (item.try_as<Documents::LineBreak>()) text += L'\n';
    }
}
std::wstring inline_text(TextBlock const& block) {
    std::wstring text;
    append_inlines(block.Inlines(), text, 0);
    return text;
}
// On 22621 the tray writes its text as Inlines, and Text() reads empty then.
std::wstring shown_text(TextBlock const& block) {
    std::wstring text{block.Text()};
    return text.empty() ? inline_text(block) : text;
}
bool network_glyph(wchar_t value) {
    return abysse::wired_glyph(value) || value == L'\uE709' || value == L'\uF384' ||
        (value >= L'\uEC3C' && value <= L'\uEC3F') || (value >= L'\uF8C3' && value <= L'\uF8CC');
}

// The elements from an element's parent upwards, with their runtime classes.
struct Ancestors {
    std::vector<DependencyObject> elements;
    std::vector<std::wstring> classes;
};
Ancestors ancestors(DependencyObject const& element, int limit) {
    Ancestors chain;
    auto parent = Media::VisualTreeHelper::GetParent(element);
    for (int level = 0; level < limit && parent; ++level) {
        chain.classes.emplace_back(winrt::get_class_name(parent));
        chain.elements.push_back(parent);
        parent = Media::VisualTreeHelper::GetParent(parent);
    }
    return chain;
}
// «Class#Name < Class < …» for the log, at most `limit` ancestors.
std::wstring describe(Ancestors const& chain, size_t limit) {
    std::wstring text;
    for (size_t index = 0; index < chain.elements.size() && index < limit; ++index) {
        if (index) text += L" < ";
        text += abysse::short_class(chain.classes[index]);
        if (auto element = chain.elements[index].try_as<FrameworkElement>()) {
            const auto name = element.Name();
            if (!name.empty()) {
                text += L'#';
                text += std::wstring_view(name);
            }
        }
    }
    return text;
}
std::wstring code_point(wchar_t value) {
    wchar_t text[8];
    swprintf_s(text, L"U+%04X", static_cast<unsigned>(value));
    return text;
}
// Control characters show as <U+0000>: a report is read up to its first U+0000 and would end there.
std::wstring in_quotes(std::wstring_view text) {
    std::wstring result = L"\"";
    for (const wchar_t c : text.substr(0, 32)) {
        if (c < 0x20 || (c >= 0x7F && c <= 0x9F)) result += L"<" + code_point(c) + L">";
        else result += c;
    }
    return result + L"\"";
}

bool in_clock(DependencyObject const& element) {
    DependencyObject parent = element;
    for (int i = 0; i < 8 && parent; ++i) {
        if (winrt::get_class_name(parent) == L"SystemTray.DateTimeIconContent") return true;
        parent = Media::VisualTreeHelper::GetParent(parent);
    }
    return false;
}

struct Icon {
    winrt::weak_ref<TextBlock> original;
    TextBlock overlay{nullptr};
    winrt::weak_ref<Grid> grid;
    winrt::Windows::Foundation::IInspectable opacity{nullptr};

    void restore() noexcept {
        try {
            if (auto text = original.get(); text && overlay && text.Opacity() == 0.0) {
                if (opacity == DependencyProperty::UnsetValue()) text.ClearValue(UIElement::OpacityProperty());
                else text.SetValue(UIElement::OpacityProperty(), opacity);
            }
        } catch (...) {}
        try { if (overlay) overlay.Visibility(Visibility::Collapsed); } catch (...) {}
        try {
            if (auto parent = grid.get(); parent && overlay) {
                uint32_t index = 0;
                if (parent.Children().IndexOf(overlay, index)) parent.Children().RemoveAt(index);
            }
        } catch (...) {}
        overlay = nullptr;
        grid = {};
        opacity = nullptr;
    }

    // Whether this is the network glyph of a tray icon whose layout we know.
    bool update(abysse::Snapshot const& snapshot) {
        auto text = original.get();
        if (!text) { restore(); return false; }
        const auto value = shown_text(text);
        if (value.size() != 1 || !network_glyph(value[0])) { restore(); return false; }
        const auto chain = ancestors(text, 32);
        const int index = abysse::tray_grid(chain.classes);
        auto host = index < 0 ? Grid{nullptr} : chain.elements[static_cast<size_t>(index)].try_as<Grid>();
        if (!host) { restore(); return false; }
        // Never replace bindings; draw only over a visible, laid-out wired glyph.
        if (!abysse::live(snapshot, GetTickCount64()) || !abysse::wired_glyph(value[0]) ||
            text.Visibility() != Visibility::Visible || (!overlay && text.Opacity() == 0.0) ||
            text.GetBindingExpression(UIElement::OpacityProperty()) || text.ActualWidth() <= 0 || text.ActualHeight() <= 0) {
            restore();
            return true;
        }
        if (overlay && grid.get() != host) restore();
        if (!overlay) {
            opacity = text.ReadLocalValue(UIElement::OpacityProperty());
            overlay = TextBlock();
            overlay.Name(L"AbyssePhysicalNetworkGlyph");
            overlay.IsHitTestVisible(false);
            Automation::AutomationProperties::SetAccessibilityView(overlay, Automation::Peers::AccessibilityView::Raw);
            overlay.HorizontalAlignment(HorizontalAlignment::Left);
            overlay.VerticalAlignment(VerticalAlignment::Top);
            grid = winrt::make_weak(host);
            host.Children().Append(overlay);
        }
        // The glyph may sit deeper than this grid: the overlay spans every cell and takes the glyph's
        // laid-out box, measured from the grid's content corner.
        const auto origin = text.TransformToVisual(host).TransformPoint({0, 0});
        const auto padding = host.Padding();
        const auto border = host.BorderThickness();
        Grid::SetRow(overlay, 0);
        Grid::SetColumn(overlay, 0);
        Grid::SetRowSpan(overlay, static_cast<int32_t>(std::max(1u, host.RowDefinitions().Size())));
        Grid::SetColumnSpan(overlay, static_cast<int32_t>(std::max(1u, host.ColumnDefinitions().Size())));
        overlay.Margin({origin.X - padding.Left - border.Left, origin.Y - padding.Top - border.Top, 0, 0});
        overlay.Width(text.ActualWidth());
        overlay.Height(text.ActualHeight());
        overlay.FontFamily(text.FontFamily());
        overlay.FontSize(text.FontSize());
        overlay.FontWeight(text.FontWeight());
        overlay.Foreground(text.Foreground());
        overlay.Padding(text.Padding());
        overlay.TextAlignment(text.TextAlignment());
        overlay.TextLineBounds(text.TextLineBounds());
        overlay.FlowDirection(text.FlowDirection());
        const wchar_t glyph[] = {abysse::wifi_glyph(snapshot.bars), 0};
        overlay.Text(glyph);
        text.Opacity(0.0);
        return true;
    }

    // For the log: a private-use glyph in the tray, whether Text() or Inlines carry it, and its ancestors.
    std::pair<wchar_t, std::wstring> report() const {
        auto text = original.get();
        if (!text) return {};
        const std::wstring value{text.Text()};
        const auto shown = value.empty() ? inline_text(text) : value;
        if (shown.size() != 1 || shown[0] < 0xE000 || shown[0] > 0xF8FF) return {};
        const auto chain = ancestors(text, 32);
        return {shown[0], code_point(shown[0]) + (value.empty() ? L" in Inlines" : L" in Text") + L", grid " +
            std::to_wstring(abysse::tray_grid(chain.classes)) + L": " + describe(chain, 24)};
    }
};

// Mirrors a property the way the original has it: a local or bound value by its current value,
// anything else left to the same style and inheritance.
void mirror_value(DependencyObject const& from, DependencyObject const& to, DependencyProperty const& property) {
    if (from.ReadLocalValue(property) == DependencyProperty::UnsetValue()) to.ClearValue(property);
    else to.SetValue(property, from.GetValue(property));
}

// For the log: what the clock shows and what we expected to find there.
std::wstring clock_report(TextBlock const& time, TextBlock const& date, bool date_shown, SYSTEMTIME const& local,
    bool converted) {
    std::wstring text = L"time Text " + in_quotes(time.Text()) + L" Inlines " + in_quotes(inline_text(time));
    if (date) {
        text += L"; date Text " + in_quotes(date.Text()) + L" Inlines " + in_quotes(inline_text(date));
        if (!date_shown) text += L" hidden";
    }
    text += L"; ours " + in_quotes(abysse::format_time(local, abysse::TimeFormat::minutes)) + L" short " +
        in_quotes(abysse::format_time(local, abysse::TimeFormat::pattern)) + L" seconds " +
        in_quotes(abysse::format_time(local, abysse::TimeFormat::seconds)) + L" date " + in_quotes(abysse::format_date(local));
    return text + (converted ? L"; zone converted" : L"; zone not converted");
}

// The tray clock keeps its time and date lines in a StackPanel. An inert copy of that panel with
// the other zone's text is laid out over it in the same Grid, by the same properties, while the
// original stays in place, transparent, with its own hit target, flyout and accessibility.
struct Clock {
    winrt::weak_ref<TextBlock> time;
    winrt::weak_ref<StackPanel> panel;
    winrt::weak_ref<Grid> grid;
    StackPanel mirror{nullptr};
    std::vector<TextBlock> lines;
    winrt::Windows::Foundation::IInspectable opacity{nullptr};

    void restore() noexcept {
        try {
            if (auto stack = panel.get(); stack && mirror && stack.Opacity() == 0.0) {
                if (opacity == DependencyProperty::UnsetValue()) stack.ClearValue(UIElement::OpacityProperty());
                else stack.SetValue(UIElement::OpacityProperty(), opacity);
            }
        } catch (...) {}
        try { if (mirror) mirror.Visibility(Visibility::Collapsed); } catch (...) {}
        try {
            if (auto parent = grid.get(); parent && mirror) {
                uint32_t index = 0;
                if (parent.Children().IndexOf(mirror, index)) parent.Children().RemoveAt(index);
            }
        } catch (...) {}
        mirror = nullptr;
        lines.clear();
        panel = {};
        grid = {};
        opacity = nullptr;
    }

    // Whether this is a tray clock whose layout we know. While the clock is wanted and not drawn,
    // `report` says why; `mismatched` when its text is not the system time in the system format.
    bool update(abysse::Snapshot const& snapshot, SYSTEMTIME const& utc, SYSTEMTIME const& local, std::wstring& report,
        bool& mismatched) {
        auto line = time.get();
        if (!line) { restore(); return false; }
        const bool wanted = abysse::clock_live(snapshot, GetTickCount64());
        auto stack = Media::VisualTreeHelper::GetParent(line).try_as<StackPanel>();
        auto parent = stack ? Media::VisualTreeHelper::GetParent(stack).try_as<Grid>() : nullptr;
        bool known = stack && parent && in_clock(stack) && !stack.GetBindingExpression(UIElement::OpacityProperty());
        std::vector<TextBlock> originals;
        TextBlock date{nullptr};
        if (known) {
            for (auto const& child : stack.Children()) {
                auto text = child.try_as<TextBlock>();
                const auto name = text ? text.Name() : winrt::hstring();
                if (name == L"DateInnerTextBlock") date = text;
                else if (name != L"TimeInnerTextBlock") { known = false; break; }
                originals.push_back(text);
            }
        }
        if (!known) {
            if (wanted) report = L"layout: TimeInnerTextBlock < " + describe(ancestors(line, 24), 24);
            restore();
            return false;
        }
        if (mirror && (panel.get() != stack || grid.get() != parent)) restore();
        if (!wanted) { restore(); return true; }
        const auto format = abysse::time_format(shown_text(line), local);
        const bool date_shown = date && date.Visibility() == Visibility::Visible;
        SYSTEMTIME zoned{};
        const bool converted = abysse::zone_time(&snapshot.zone, utc, zoned);
        if (format == abysse::TimeFormat::unknown || (date_shown && !abysse::date_matches(shown_text(date), local)) ||
            !converted) {
            report = clock_report(line, date, date_shown, local, converted);
            mismatched = true;
            restore();
            return true;
        }
        if (mirror && lines.size() != originals.size()) restore();
        if (!mirror) {
            opacity = stack.ReadLocalValue(UIElement::OpacityProperty());
            mirror = StackPanel();
            mirror.Name(L"AbysseZoneClock");
            mirror.IsHitTestVisible(false);
            Automation::AutomationProperties::SetAccessibilityView(mirror, Automation::Peers::AccessibilityView::Raw);
            for (size_t i = 0; i < originals.size(); ++i) {
                TextBlock copy;
                copy.IsHitTestVisible(false);
                Automation::AutomationProperties::SetAccessibilityView(copy, Automation::Peers::AccessibilityView::Raw);
                mirror.Children().Append(copy);
                lines.push_back(copy);
            }
            panel = winrt::make_weak(stack);
            grid = winrt::make_weak(parent);
            parent.Children().Append(mirror);
        }
        for (auto const& property : {
                 FrameworkElement::StyleProperty(), StackPanel::OrientationProperty(), StackPanel::SpacingProperty(),
                 StackPanel::PaddingProperty(), FrameworkElement::MarginProperty(),
                 FrameworkElement::HorizontalAlignmentProperty(), FrameworkElement::VerticalAlignmentProperty(),
                 FrameworkElement::FlowDirectionProperty(), FrameworkElement::WidthProperty(),
                 FrameworkElement::HeightProperty(), FrameworkElement::MinWidthProperty(),
                 FrameworkElement::MinHeightProperty(), FrameworkElement::MaxWidthProperty(),
                 FrameworkElement::MaxHeightProperty(), UIElement::VisibilityProperty(), Grid::RowProperty(),
                 Grid::ColumnProperty(), Grid::RowSpanProperty(), Grid::ColumnSpanProperty()}) {
            mirror_value(stack, mirror, property);
        }
        for (size_t i = 0; i < originals.size(); ++i) {
            for (auto const& property : {
                     FrameworkElement::StyleProperty(), TextBlock::FontFamilyProperty(), TextBlock::FontSizeProperty(),
                     TextBlock::FontWeightProperty(), TextBlock::FontStyleProperty(), TextBlock::FontStretchProperty(),
                     TextBlock::CharacterSpacingProperty(), TextBlock::ForegroundProperty(),
                     FrameworkElement::MarginProperty(), TextBlock::PaddingProperty(),
                     FrameworkElement::HorizontalAlignmentProperty(), FrameworkElement::VerticalAlignmentProperty(),
                     TextBlock::TextAlignmentProperty(), TextBlock::HorizontalTextAlignmentProperty(),
                     TextBlock::TextLineBoundsProperty(), TextBlock::LineHeightProperty(),
                     TextBlock::LineStackingStrategyProperty(), TextBlock::OpticalMarginAlignmentProperty(),
                     TextBlock::TextWrappingProperty(), TextBlock::TextTrimmingProperty(), TextBlock::MaxLinesProperty(),
                     FrameworkElement::FlowDirectionProperty(), FrameworkElement::WidthProperty(),
                     FrameworkElement::MinWidthProperty(), FrameworkElement::MaxWidthProperty(),
                     UIElement::VisibilityProperty(), UIElement::OpacityProperty()}) {
                mirror_value(originals[i], lines[i], property);
            }
            const auto text = originals[i] == date ? abysse::format_date(zoned) : abysse::format_time(zoned, format);
            if (std::wstring_view(lines[i].Text()) != text) lines[i].Text(text);
        }
        stack.Opacity(0.0);
        return true;
    }
};

struct UiThread {
    std::vector<std::unique_ptr<Icon>> icons;
    std::vector<std::unique_ptr<Clock>> clocks;
    abysse::Report* slot = nullptr;
    UINT_PTR timer = 0;
    bool updating = false;
    LONG previous_targets = 0, previous_applied = 0;
    LONG previous_clock_targets = 0, previous_clock_applied = 0, previous_clock_mismatched = 0;

    void tick() noexcept {
        if (updating || !shared) return;
        if (static_cast<DWORD>(shared->explorer_pid) != GetCurrentProcessId()) {
            for (const auto& icon : icons) icon->restore();
            for (const auto& clock : clocks) clock->restore();
            return;
        }
        updating = true;
        LONG targets = 0, applied = 0;
        const auto snapshot = shared->error ? abysse::Snapshot{} : abysse::read(shared);
        for (auto it = icons.begin(); it != icons.end();) {
            auto& icon = **it;
            try {
                if (!icon.original.get()) { icon.restore(); it = icons.erase(it); continue; }
                if (icon.update(snapshot)) ++targets;
                if (icon.overlay) ++applied;
            } catch (...) {
                icon.restore();
                InterlockedExchange(&shared->error, winrt::to_hresult());
            }
            ++it;
        }
        InterlockedExchangeAdd(&shared->targets, targets - previous_targets);
        InterlockedExchangeAdd(&shared->applied, applied - previous_applied);
        previous_targets = targets;
        previous_applied = applied;

        // Both times come from one instant, so the local and the zone clock turn over together.
        SYSTEMTIME utc{}, local{};
        GetSystemTime(&utc);
        const bool local_known = abysse::zone_time(nullptr, utc, local);
        LONG clock_targets = 0, clock_applied = 0, clock_mismatched = 0;
        std::wstring clock_reports;
        for (auto it = clocks.begin(); it != clocks.end();) {
            auto& clock = **it;
            try {
                if (!clock.time.get()) { clock.restore(); it = clocks.erase(it); continue; }
                std::wstring report;
                bool mismatched = false;
                if (!local_known) clock.restore();
                else if (clock.update(snapshot, utc, local, report, mismatched)) ++clock_targets;
                if (clock.mirror) ++clock_applied;
                if (mismatched) ++clock_mismatched;
                if (!report.empty()) clock_reports += (clock_reports.empty() ? L"" : L" | ") + report;
            } catch (...) {
                clock.restore();
                InterlockedExchange(&shared->error, winrt::to_hresult());
            }
            ++it;
        }
        InterlockedExchangeAdd(&shared->clock_targets, clock_targets - previous_clock_targets);
        InterlockedExchangeAdd(&shared->clock_applied, clock_applied - previous_clock_applied);
        InterlockedExchangeAdd(&shared->clock_mismatched, clock_mismatched - previous_clock_mismatched);
        previous_clock_targets = clock_targets;
        previous_clock_applied = clock_applied;
        previous_clock_mismatched = clock_mismatched;

        // When the Wi-Fi glyph is wanted and this thread draws none, say what its tray holds.
        std::wstring icon_reports;
        if (abysse::live(snapshot, GetTickCount64()) && applied == 0) {
            std::vector<std::pair<wchar_t, std::wstring>> found;
            for (const auto& icon : icons) {
                try {
                    if (auto entry = icon->report(); entry.first) found.push_back(std::move(entry));
                } catch (...) {}
            }
            std::stable_partition(found.begin(), found.end(), [](auto const& entry) { return network_glyph(entry.first); });
            for (size_t index = 0; index < found.size() && index < 6; ++index) {
                icon_reports += (index ? L" | " : L"") + found[index].second;
            }
        }
        if (!slot && (!clock_reports.empty() || !icon_reports.empty())) {
            slot = abysse::report_slot(shared, GetCurrentThreadId());
        }
        if (slot) abysse::write_report(slot, clock_reports, icon_reports, GetTickCount64());
        updating = false;
    }
};
thread_local UiThread ui;
void CALLBACK tick(HWND, UINT, UINT_PTR, DWORD) noexcept { ui.tick(); }
void observe(TextBlock const& text) {
    const auto name = text.Name();
    if (name == L"InnerTextBlock") {
        for (const auto& icon : ui.icons) if (icon->original.get() == text) return;
        if (ui.icons.size() >= 256) return;
        auto icon = std::make_unique<Icon>();
        icon->original = winrt::make_weak(text);
        ui.icons.push_back(std::move(icon));
    } else if (name == L"TimeInnerTextBlock") {
        for (const auto& clock : ui.clocks) if (clock->time.get() == text) return;
        if (ui.clocks.size() >= 32) return;
        auto clock = std::make_unique<Clock>();
        clock->time = winrt::make_weak(text);
        ui.clocks.push_back(std::move(clock));
    } else {
        return;
    }
    if (!ui.timer) ui.timer = SetTimer(nullptr, 0, 500, tick);
}

struct Watcher : winrt::implements<Watcher, IVisualTreeServiceCallback2, winrt::non_agile> {
    winrt::com_ptr<IXamlDiagnostics> diagnostics;
    explicit Watcher(IUnknown* site) { winrt::check_hresult(site->QueryInterface(__uuidof(IXamlDiagnostics), diagnostics.put_void())); }
    HRESULT STDMETHODCALLTYPE OnVisualTreeChange(ParentChildRelation, VisualElement element, VisualMutationType mutation) noexcept override {
        if (mutation != Add) return S_OK;
        try {
            winrt::Windows::Foundation::IInspectable object{nullptr};
            winrt::check_hresult(diagnostics->GetIInspectableFromHandle(element.Handle, reinterpret_cast<::IInspectable**>(winrt::put_abi(object))));
            if (auto text = object.try_as<TextBlock>()) {
                if (text.Dispatcher().HasThreadAccess()) observe(text);
                else {
                    auto weak = winrt::make_weak(text);
                    text.Dispatcher().RunAsync(winrt::Windows::UI::Core::CoreDispatcherPriority::Low, [weak] {
                        try { if (auto current = weak.get()) observe(current); } catch (...) {}
                    });
                }
            }
        } catch (...) {}
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE OnElementStateChanged(InstanceHandle, VisualElementState, LPCWSTR) noexcept override { return S_OK; }
};
winrt::com_ptr<Watcher> watcher;

struct Tap : winrt::implements<Tap, IObjectWithSite, winrt::non_agile> {
    winrt::com_ptr<IUnknown> site;
    HRESULT STDMETHODCALLTYPE SetSite(IUnknown* value) noexcept override {
        try {
            site.copy_from(value);
            if (!site) return S_OK;
            std::call_once(initialized, [&] {
                shared = abysse::attach_shared(abysse::mapping_name, section);
                if (!shared) winrt::throw_last_error();
                // XAML retains callbacks. Keep code resident, but the lease restores visuals when the host exits.
                if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_PIN,
                    reinterpret_cast<LPCWSTR>(&tick), &pinned)) winrt::throw_last_error();
                watcher = winrt::make_self<Watcher>(site.get());
                watcher->AddRef();
                HANDLE thread = CreateThread(nullptr, 0, [](void* context) -> DWORD {
                    auto observer = static_cast<Watcher*>(context);
                    try {
                        winrt::init_apartment(winrt::apartment_type::multi_threaded);
                        winrt::check_hresult(observer->diagnostics.as<IVisualTreeService>()->AdviseVisualTreeChange(observer));
                        InterlockedExchange(&shared->explorer_pid, GetCurrentProcessId());
                    } catch (...) { InterlockedExchange(&shared->error, winrt::to_hresult()); }
                    observer->Release();
                    return 0;
                }, watcher.get(), 0, nullptr);
                if (!thread) { watcher->Release(); winrt::throw_last_error(); }
                CloseHandle(thread);
            });
            return S_OK;
        } catch (...) { return winrt::to_hresult(); }
    }
    HRESULT STDMETHODCALLTYPE GetSite(REFIID iid, void** result) noexcept override { return site ? site->QueryInterface(iid, result) : E_FAIL; }
};
struct Factory : winrt::implements<Factory, IClassFactory> {
    HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID iid, void** result) noexcept override {
        if (!result) return E_POINTER;
        *result = nullptr;
        if (outer) return CLASS_E_NOAGGREGATION;
        try { return winrt::make_self<Tap>()->QueryInterface(iid, result); } catch (...) { return winrt::to_hresult(); }
    }
    HRESULT STDMETHODCALLTYPE LockServer(BOOL) noexcept override { return S_OK; }
};
}
STDAPI DllGetClassObject(REFCLSID clsid, REFIID iid, void** result) {
    if (!result) return E_POINTER;
    *result = nullptr;
    if (clsid != abysse::tap_clsid) return CLASS_E_CLASSNOTAVAILABLE;
    try { return winrt::make_self<Factory>()->QueryInterface(iid, result); } catch (...) { return winrt::to_hresult(); }
}
STDAPI DllCanUnloadNow() { return S_FALSE; }
