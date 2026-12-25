import { useMemo, useRef, useState } from "react";
import { Sociogram } from "sociogram/react";
import { SociogramSearch } from "sociogram/react/search";
import { SociogramTypeColorLegend } from "sociogram/react/legend";
import { SociogramHistogram } from "sociogram/react/histogram";
import { SociogramTimeline } from "sociogram/react/timeline";
import type { SociogramView } from "sociogram";
import type { SociogramHandle } from "sociogram/react";
import { communityGraph } from "./graph";

export function App() {
  // Create the graph once; a new object would replace it on screen.
  const graph = useMemo(() => communityGraph(), []);
  const handle = useRef<SociogramHandle>(null);
  const [shown, setShown] = useState(true);
  const [status, setStatus] = useState("loading");
  const [clicks, setClicks] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [view, setView] = useState<SociogramView>();
  const [picked, setPicked] = useState<number>();
  const [inLegend, setInLegend] = useState<number>();
  const [brushed, setBrushed] = useState<number>();
  const [played, setPlayed] = useState<number>();

  const toggle = () => {
    setStatus("loading"); // a new mount starts from scratch
    setShown((s) => !s);
  };

  return (
    <>
      <p>
        <button id="toggle" onClick={toggle}>
          {shown ? "Unmount" : "Mount"}
        </button>
        <button id="fit" onClick={() => handle.current?.fitView()}>Fit</button>
        <button id="reheat" onClick={() => handle.current?.reheat()}>Reheat</button>
        <span id="status" data-status={shown ? status : "unmounted"}>{shown ? status : "unmounted"}</span>{" "}
        clicks: <span id="clicks">{clicks}</span> hover: <span id="hover">{hover ?? "none"}</span> picked: <span id="picked">{picked ?? "none"}</span> legend: <span id="legend">{inLegend ?? "none"}</span> brushed: <span id="brushed">{brushed ?? "none"}</span> played: <span id="played">{played ?? "none"}</span>
      </p>
      <SociogramSearch
        view={view}
        style={{ width: 260, marginBottom: 8 }}
        onSelect={({ index }) => setPicked(index)}
      />
      {shown && (
        <div className="graph">
          <Sociogram
            ref={handle}
            data={graph}
            onReady={(ready) => {
              setView(ready);
              setStatus("ready");
            }}
            onError={(error, phase) => setStatus(`error (${phase}): ${error.message}`)}
            onNodeClick={() => setClicks((c) => c + 1)}
            onNodeHover={setHover}
            fallback={(error) => <p style={{ padding: 16 }}>WebGPU is not available: {error.message}</p>}
          />
        </div>
      )}
      <SociogramTypeColorLegend view={view} label="Communities" style={{ width: 260, marginTop: 8 }} onSelect={({ nodes }) => setInLegend(nodes.length)} />
      <SociogramHistogram view={view} metric="degree" label="Links per node" style={{ width: 260, marginTop: 8 }} onSelection={() => setBrushed(view?.getSelection().length)} />
      <SociogramTimeline view={view} accessor="joined" label="Joined" animationSpeed={20} style={{ marginTop: 8 }} onAnimationPause={() => setPlayed(view?.getSelection().length)} />
    </>
  );
}
