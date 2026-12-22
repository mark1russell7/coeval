import { Component, type ComponentType, type ReactElement, type ReactNode } from "react";

/** The props of the boundary of an island. */
interface BoundaryProps {
  readonly children: ReactNode;
  /** This function removes the cause of the error, if there is one, before the new start. */
  readonly again?: (() => void) | undefined;
}

interface BoundaryState {
  readonly error: { readonly message: string } | undefined;
}

/** This function gives the text of a thrown value. */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : String(error);
}

/**
 * The error boundary of an island. When a render of the island throws, the page shows the message and a button that
 * starts the island again. React writes the error with its place to the console, thus the site check finds it.
 */
class Boundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: undefined };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: { message: messageOf(error) } };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    return (
      <figure className="ce-figure cv-stopped not-content" role="alert">
        <p>
          <strong>This figure stopped.</strong> The error is: <span className="ce-mono">{error.message}</span>
        </p>
        <button
          type="button"
          className="ce-btn"
          onClick={() => {
            this.props.again?.();
            this.setState({ error: undefined });
          }}
        >
          Start again
        </button>
      </figure>
    );
  }
}

const ISLANDS = new WeakSet<object>();

/**
 * This function makes an island of a component: the component inside an error boundary. Each component that a page starts
 * in the browser is an island, thus an error in it does not leave an empty page.
 *
 * @param Part - The component.
 * @param again - A function that removes the cause of an error before the new start, for example a link in the address.
 * @returns The component with its boundary.
 */
export function island<P extends object>(Part: ComponentType<P>, again?: () => void): (props: P) => ReactElement {
  const Island = (props: P): ReactElement => (
    <Boundary again={again}>
      <Part {...props} />
    </Boundary>
  );
  Island.displayName = `island(${Part.displayName ?? Part.name})`;
  ISLANDS.add(Island);
  return Island;
}

/**
 * This function tells if a component is an island.
 *
 * @param component - The component.
 * @returns `true` for a component of the function `island`.
 */
export function isIsland(component: unknown): boolean {
  return typeof component === "function" && ISLANDS.has(component);
}
