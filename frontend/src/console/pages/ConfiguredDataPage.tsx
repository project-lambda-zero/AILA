import type { ComponentProps, JSX } from "react";

import DataPage from "./DataPage";
import { PAGE_CONFIGS } from "./configs";

export type ConfiguredPageKey = keyof typeof PAGE_CONFIGS;
type DataPageProps = ComponentProps<typeof DataPage>;

export interface ConfiguredDataPageProps extends Omit<DataPageProps, "config" | "configKey"> {
  configKey: ConfiguredPageKey;
}

/** Lazy boundary for the declarative page family. Keeping the config map and
 * DataPage imports here prevents their viewers and form machinery from entering
 * the shell's eager registry chunk. */
export default function ConfiguredDataPage({ configKey, ...props }: ConfiguredDataPageProps): JSX.Element {
  return <DataPage config={PAGE_CONFIGS[configKey]} configKey={configKey} {...props} />;
}
