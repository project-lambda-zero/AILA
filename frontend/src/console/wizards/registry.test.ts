import { describe, expect, it } from "vitest";

import { primaryWizardIdForModule, resolveWizard, wizardsForModule } from "./registry";

const reader = { platformAdmin: false };
const platformAdmin = { platformAdmin: true };

describe("wizard capability policy", () => {
  it("does not offer or directly resolve platform-admin wizards for readers", () => {
    const offered = wizardsForModule("vr", reader);
    expect(offered.map((wizard) => wizard.id)).toEqual(["vr-intake", "vr-upload"]);
    expect(resolveWizard("admin-automation", reader)).toBeNull();
    expect(resolveWizard("tag-vocabulary", reader)).toBeNull();
    expect(resolveWizard("vuln-system", reader)).toBeNull();
    expect(primaryWizardIdForModule("vulnerability", reader)).toBeNull();
  });

  it("keeps ordinary wizards available and allows declared platform-admin surfaces", () => {
    expect(resolveWizard("vr-intake", reader)?.id).toBe("vr-intake");
    expect(resolveWizard("admin-automation", platformAdmin)?.id).toBe("admin-automation");
    expect(wizardsForModule("vulnerability", platformAdmin).map((wizard) => wizard.id)).toContain("vuln-system");
    expect(primaryWizardIdForModule("vulnerability", platformAdmin)).toBe("vuln-system");
  });
});
