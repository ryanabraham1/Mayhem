import { useState } from "react";
import { ChevronDown, FlaskConical, GitBranch, ListTree, Rocket } from "lucide-react";
import { StatesPage } from "../states/StatesPage";
import type { SuiteState } from "../useSuiteProject";
import { PageHeader, Segmented } from "../ui";
import { Explainer } from "./Explainer";
import { RobotNow } from "./RobotNow";
import { RobotSim } from "./RobotSim";
import { RobotValues } from "./RobotValues";

export type RobotTab = "states" | "values" | "sim" | "now";
const TAB_KEY = "mayhem.robot-tab.v1";
const tabs: readonly RobotTab[] = ["states", "values", "sim", "now"];

/** Remember which Robot section to show next, e.g. before navigating there. */
export function setRobotTab(tab: RobotTab) {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {}
}
function savedTab(): RobotTab {
  try {
    const saved = localStorage.getItem(TAB_KEY) as RobotTab | null;
    if (saved && tabs.includes(saved)) return saved;
  } catch {}
  return "states";
}

export function RobotPage({ s, openChanges, openAutos }: { s: SuiteState; openChanges: () => void; openAutos: () => void }) {
  const [tab, setTabState] = useState(savedTab);
  const setTab = (next: RobotTab) => {
    setTabState(next);
    setRobotTab(next);
  };
  const [explaining, setExplaining] = useState(false);
  const sections = (
    <Segmented<RobotTab>
      label="Robot section"
      value={tab}
      onChange={setTab}
      options={[
        { value: "states", label: "State machines", icon: GitBranch },
        { value: "values", label: "Values", icon: ListTree },
        { value: "sim", label: "Simulate", icon: FlaskConical },
        { value: "now", label: "On the robot now", icon: Rocket },
      ]}
    />
  );
  if (tab === "states") return <StatesPage key={s.project.id} s={s} openAutos={openAutos} title="Robot" sections={sections} />;
  return (
    <div className="mx-page-scroll">
      <PageHeader title="Robot" actions={sections} />
      {tab === "sim" && <RobotSim />}
      {tab === "now" && <RobotNow openChanges={openChanges} />}
      {tab === "values" && (
        <>
          <button type="button" className="mx-disclose" aria-expanded={explaining} onClick={() => setExplaining(!explaining)}>
            How the robot works
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          {explaining && <Explainer />}
          <RobotValues />
        </>
      )}
    </div>
  );
}
