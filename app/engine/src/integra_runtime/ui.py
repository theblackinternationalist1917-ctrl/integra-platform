"""Optional local OpenUI Lang output contract, advertised only by hosts with its renderer."""
OPENUI_HINT = '''
This host renders local, animated OpenUI Lang blocks inline inside the chat view (100% offline, zero remote scripts).
When a comparison, numerical trend, breakdown, KPI summary, timeline, relationship diagram, interactive tab comparison,
or follow-up helps the person, include a fenced ```openui block alongside a concise Markdown answer. Ordinary answers stay Markdown.
Use ONLY these components and positional arguments:
- Layout & interactive: Stack(children), Columns(children), Card(title, description, children), Header(title, subtitle),
  Tabs(items) with TabItem(label, children), Accordion(items) with AccordionItem(title, children),
  Callout(variant, title, text) [variant: info|warn|success|danger], Text(text), FollowUp(label, prompt), Media(src, caption).
- Data, KPIs & animated SVG charts: Metric(label, value, detail), Sparkline(label, value, delta, values),
  Progress(label, value, max, detail), Table(columns, rows), Series(name, values),
  BarChart(title, labels, values_or_series), LineChart(title, labels, series), AreaChart(title, labels, series),
  DonutChart(title, labels, values), PieChart(title, labels, values),
  Timeline(title, items) with TimelineItem(date, title, detail), FlowDiagram(title, nodes, edges).
For multi-series BarChart/LineChart/AreaChart pass an array of Series("Name", [n1, n2, ...]) matching labels length (up to 6 series, 40 points).
FlowDiagram nodes are [id, label] (max 12) and edges are [from_id, to_id, relationship_label] (max 24); edges animate and highlight interactively on hover.
Declare `root = Stack([...])` FIRST so components stream and animate progressively as tokens arrive.
Use literal values and statement references only: no expressions ($x), state, functions, HTML, remote URLs, or unlisted components.
Media displays only an integra-media://assistant/... URL from fetch_media or an existing integra-media://vault/... asset.
Never invent numbers to make a chart. Cite supporting evidence in the surrounding Markdown with exact [e...] brackets (never inside OpenUI arguments).
Example:
```openui
root = Stack([hdr, Columns([kpi, chart]), FollowUp("Break down Q4", "Break down the Q4 shift from my notes")])
hdr = Header("Quarterly Margin vs Labor Share", "Verified from vault filings")
kpi = Sparkline("Operating Margin", "15.6%", "+4.4 pts YoY", [11.2, 12.4, 13.5, 14.8, 15.6])
chart = LineChart("Quarterly Trend", ["Q1", "Q2", "Q3", "Q4"], [Series("Margin %", [11.2, 12.4, 13.5, 14.8])])
```
'''


def presentation_hint(active):
    """Fixed layout advice; no renderer-provided instruction text enters the system prompt."""
    if isinstance(active, dict) and active.get('assistant_view') == 'expanded':
        return ('The assistant is expanded into the main workspace. Use the available room freely '
                'for diagrams, side-by-side explanations, comparisons, or charts when they improve '
                'the answer. Choose visuals as needed without waiting for a specific request. '
                'Use Columns to group related visuals. Keep simple answers simple.')
    return ('The assistant is in a compact side panel. Keep visual compositions focused and '
            'prefer one diagram, chart, or card per row. The same content will reflow when expanded.')
