# Logs

Every recording is checked for red flags and power problems as soon as it arrives.

![The Logs tab](/img/suite/logs.jpg)

## The library

Import a `.wpilog` with **Import log**, or let [log collection](/suite/robot#log-collection) bring them in. Recordings are stored on this computer. Filter the list by name; right-click a recording to open its report, open it in AdvantageScope, export the original, copy its name or path, archive it, or delete it.

**Team cloud** (desktop) lists recordings your teammates uploaded to the team site. Download one into your library with its cloud button. It needs a device token; **Add token** takes you to [Team upload](/suite/robot#team-upload).

Supported: WPILOG 1.0 scalars, arrays, and structs from the schemas in the log (AdvantageKit and custom structs too). Unknown types are reported, not dropped silently. Files open up to 512 MB. Past two million samples, repeated values collapse (nothing visible changes), then high-rate signals are thinned keeping their lows and highs; battery voltage, total current and loop timing stay whole, and **Coverage and limits** lists what was thinned. Team uploads are gzipped to save storage.

## The report

The report is one page. Buttons in the header open the log in AdvantageScope and upload it; the '…' menu exports the original or the report, archives or deletes. Below are the verdict, a timeline of findings, and a graph with a shared cursor:

| Graph | Use |
| --- | --- |
| **Power** | Lowest battery, the voltage graph against the 6.8 V brownout line, peak draw and energy. Estimated currents are labeled. |
| **Field** | Replay recognized pose data at the cursor. |
| **Any signal** | Search channels and plot them at the cursor. |

Under the graph:

- **What went wrong.** The findings. Click one to move the cursor there and graph its signal.
- **Biggest current draws.** The top five; expand for all. Click one to graph it.
- **Signal mapping** and **Coverage and limits** (collapsed). Coverage says which signals the findings could and couldn't use.

### Signal mapping

Mayhem finds voltage and current signals by name. If it guesses wrong, set them under **Signal mapping**, one per device, or open **Agent / custom signal mapping**: **Download signal catalog**, have an agent write the mapping, paste it, and **Apply mapping**. **Reset to automatic detection** undoes it. Mappings are saved per recording and match the team site's Logs page.

Findings depend on which signals are in the log. Check each one against its evidence.
