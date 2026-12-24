import { Component, type ErrorInfo, type ReactNode } from 'react';

/* Boundary: catches what its subtree throws and draws `fallback`, or nothing. It has no look of
   its own, so an effect can use it; ErrorBoundary (components/error-boundary.tsx) adds the card. */
export interface BoundaryProps {
  children?: ReactNode;
  fallback?: (error: Error, reset: () => void) => ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface State {
  error: Error | null;
}

export class Boundary<P extends BoundaryProps = BoundaryProps> extends Component<P, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
  }

  reset = () => this.setState({ error: null });

  /** What to draw for an error when no `fallback` was given. */
  protected renderError(_error: Error): ReactNode {
    return null;
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);
    return this.renderError(error);
  }
}
