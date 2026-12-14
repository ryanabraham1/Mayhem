import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

interface Props {
  /** A change here (the pane became another kind of view) tries again by itself. */
  resetKey?: string;
  children: ReactNode;
}

/** One pane's view that throws shows the error in that pane, with a Retry, instead of blanking the whole page. */
export class PaneErrorBoundary extends Component<Props, { error: Error | null; attempt: number }> {
  state = { error: null as Error | null, attempt: 0 };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("A Studio pane stopped working:", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    const { error, attempt } = this.state;
    // A new key on Retry mounts the view afresh.
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    return (
      <div className="st-pane-error" role="alert">
        <TriangleAlert size={18} />
        <strong>This view stopped working</strong>
        <code>{error.message || "Unknown error"}</code>
        <button className="st-btn" onClick={() => this.setState({ error: null, attempt: attempt + 1 })}>
          Retry
        </button>
      </div>
    );
  }
}
