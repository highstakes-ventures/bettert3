export const WORKFLOW_ACTION_EVENT = "t3:ticket-workflow";

let pendingAction: "ticket" | null = null;

export function requestWorkflowAction(action: "ticket") {
  pendingAction = action;
  window.dispatchEvent(new CustomEvent(WORKFLOW_ACTION_EVENT, { detail: action }));
}

export function peekWorkflowAction() {
  return pendingAction;
}

// A closed mobile sidebar mounts its controls after the action opens the sheet.
export function takeWorkflowAction() {
  const action = pendingAction;
  pendingAction = null;
  return action;
}
