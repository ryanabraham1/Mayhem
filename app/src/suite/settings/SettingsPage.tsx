import { useState } from "react";
import { Bot, Cable, CalendarDays, Cpu, FolderOpen, HardDriveDownload, History, Keyboard, LifeBuoy, Monitor, Moon, Palette, RefreshCw, SlidersHorizontal, Sun } from "lucide-react";
import { SEASONS } from "../core/seasons.ts";
import { recoverySnapshot, download } from "../storage";
import { Button, Dot, PageHeader, Panel, Segmented } from "../ui";
import { shortcutGroups } from "../autos/ShortcutSheet";
import { checkForUpdate, installUpdate, useUpdater } from "../../updater";
import { AgentsPage } from "../agents/AgentsPage";
import { SignalsEditor } from "../SignalsEditor";
import { CollectionPanel, ConnectionPanel, LimitsPanel, UploadPanel, ViewerPanel } from "./RobotPanels";
import type { SuiteState } from "../useSuiteProject";

export type SettingsTab = "general" | "project" | "robot" | "connection" | "logs" | "agents";
const TAB_KEY = "mayhem.settings-tab.v1";
const tabs: readonly SettingsTab[] = ["general", "project", "robot", "connection", "logs", "agents"];

/** Remember which section Settings shows next, e.g. before navigating there. */
export function setSettingsTab(tab: SettingsTab) {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {}
}
function savedTab(): SettingsTab {
  try {
    const saved = localStorage.getItem(TAB_KEY) as SettingsTab | null;
    if (saved && tabs.includes(saved)) return saved;
  } catch {}
  return "general";
}

export type ThemeChoice = "light" | "dark" | "system";

export function SettingsPage({
  theme,
  setTheme,
  notify,
  version,
  s,
  openProjects,
}: {
  theme: ThemeChoice;
  setTheme: (t: ThemeChoice) => void;
  notify: (m: string) => void;
  version: string;
  s: SuiteState;
  openProjects: () => void;
}) {
  const [tab, setTabState] = useState(savedTab);
  const setTab = (next: SettingsTab) => {
    setTabState(next);
    setSettingsTab(next);
  };
  const u = useUpdater();
  const busy = ["checking", "downloading", "restarting"].includes(u.phase);
  const ready = u.version && (u.phase === "available" || u.phase === "error");
  return (
    <div className="mx-page-scroll">
      <PageHeader
        title="Settings"
        subtitle={`Mayhem ${version}`}
        actions={
          <Segmented<SettingsTab>
            label="Settings section"
            value={tab}
            onChange={setTab}
            options={[
              { value: "general", label: "General", icon: SlidersHorizontal },
              { value: "project", label: "Project", icon: FolderOpen },
              { value: "robot", label: "Drive limits", icon: Cpu },
              { value: "connection", label: "Connection", icon: Cable },
              { value: "logs", label: "Log collection", icon: HardDriveDownload },
              { value: "agents", label: "Agents", icon: Bot },
            ]}
          />
        }
      />
      {tab === "general" && (
        <div className="mx-robot-grid">
          <div className="mx-col">
            <Panel title="Game" icon={CalendarDays}>
              <Segmented<string>
                label="Game year"
                value={String(s.season.year)}
                onChange={(year) => {
                  const next = SEASONS.find((g) => String(g.year) === year);
                  if (next) s.setSeason(next);
                }}
                options={SEASONS.map((g) => ({ value: String(g.year), label: g.name, title: `${g.autoSeconds} s auto period` }))}
              />
              <p className="mx-help">
                Sets the field the autos are drawn and checked on, its size in the exported header, and the length of the
                auto period ({s.season.autoSeconds} s in {s.season.year}). Autos keep their goals; undo switches back.
              </p>
            </Panel>
            <Panel title="Appearance" icon={Palette}>
              <Segmented<ThemeChoice>
                label="Theme"
                value={theme}
                onChange={setTheme}
                options={[
                  { value: "light", label: "Light", icon: Sun },
                  { value: "dark", label: "Dark", icon: Moon },
                  { value: "system", label: "Match system", icon: Monitor },
                ]}
              />
            </Panel>
            <Panel title="Keyboard shortcuts" icon={Keyboard}>
              {shortcutGroups.map((group) => (
                <section className="mx-dialog-section" key={group.title}>
                  <h3>{group.title}</h3>
                  <dl className="mx-shortcuts">
                    {group.keys.map(([keys, action]) => (
                      <div key={keys}>
                        <dt><kbd>{keys}</kbd></dt>
                        <dd>{action}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </Panel>
          </div>
          <div className="mx-col">
            <Panel title="Updates" icon={RefreshCw}>
              <p className="mx-help">{u.current ? `Mayhem v${u.current}` : `Mayhem ${version}`}</p>
              {ready ? (
                <Button variant="primary" onClick={() => void installUpdate()}>
                  Install {u.version}
                </Button>
              ) : (
                <Button icon={RefreshCw} disabled={busy} onClick={() => void checkForUpdate(true, notify)}>
                  {u.phase === "checking"
                    ? "Checking…"
                    : u.phase === "downloading"
                      ? "Downloading…"
                      : u.phase === "restarting"
                        ? "Restarting…"
                        : "Check for updates"}
                </Button>
              )}
            </Panel>
            <Panel title="Recovery" icon={LifeBuoy}>
              <p className="mx-help">
                Mayhem keeps the previous valid save. If a saved project is ever damaged, the original is set aside here
                before anything replaces it.
              </p>
              <Button
                icon={History}
                onClick={() => {
                  try {
                    const raw = recoverySnapshot();
                    if (raw) download("mayhem-recovery.json", raw);
                    else notify("There's no recovery snapshot. Nothing has been damaged.");
                  } catch (e) {
                    notify(String(e));
                  }
                }}
              >
                Export recovery snapshot
              </Button>
            </Panel>
          </div>
        </div>
      )}
      {tab === "project" && (
        <Panel title="Project" icon={FolderOpen}>
          <p>
            <strong>{s.project.name}</strong>
          </p>
          <p className="mx-help">
            {s.projectPath ? (
              <>
                Watching file <code>{s.projectPath}</code>
              </>
            ) : (
              "Saved on this computer."
            )}
          </p>
          <div className="mx-btn-row">
            <Button icon={FolderOpen} onClick={openProjects}>
              Manage projects
            </Button>
          </div>
        </Panel>
      )}
      {tab === "robot" && (
        <>
          <div className="mx-robot-grid">
            <LimitsPanel s={s} />
            <SignalsEditor project={s.project} commit={s.commit} />
          </div>
          <p className="mx-foot-note">
            <Dot /> Lengths are in meters and angles in degrees; exported code uses meters and radians.
            Field coordinates use the blue-alliance origin.
          </p>
        </>
      )}
      {tab === "connection" && (
        <div className="mx-robot-grid">
          <ConnectionPanel />
          <ViewerPanel />
        </div>
      )}
      {tab === "logs" && (
        <div className="mx-robot-grid">
          <CollectionPanel />
          <UploadPanel />
        </div>
      )}
      {tab === "agents" && (
        <section className="mx-settings-agents" aria-label="Agents and the project file">
          <h2>Agents and the project file</h2>
          <AgentsPage key={s.project.id} s={s} />
        </section>
      )}
    </div>
  );
}
