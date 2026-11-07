import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
export class RecoveryBoundary extends Component<{ children: ReactNode }, { failed: boolean; generation: number }> {
  state = { failed: false, generation: 0 };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <div className="min-h-dvh flex flex-col items-center justify-center gap-4 bg-background text-foreground px-6"><h1 className="font-display text-2xl">Let’s bring this view back</h1><p className="font-body text-sm">Your saved uploads are still safe.</p><Button onClick={() => this.setState({ failed: false, generation: this.state.generation + 1 })}>Reload View</Button></div>;
    return <div key={this.state.generation}>{this.props.children}</div>;
  }
}