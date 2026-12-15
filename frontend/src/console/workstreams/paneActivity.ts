import { createContext } from "react";

export interface WorkstreamPaneActivity {
  active: boolean;
}

export const WorkstreamPaneActivityContext = createContext<WorkstreamPaneActivity>({ active: true });
