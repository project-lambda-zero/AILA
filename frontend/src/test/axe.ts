import axe from "axe-core";
import { expect } from "vitest";

/** Audit only normative WCAG rules; component fixtures intentionally omit
 * page-level best-practice landmarks unless the fixture supplies them. */
export async function expectNoAxeViolations(root: Element): Promise<void> {
  const results = await axe.run(root, {
    runOnly: {
      type: "tag",
      values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
    },
  });
  const details = results.violations
    .map((violation) => `${violation.id}: ${violation.help}\n${violation.nodes.map((node) => node.target.join(" ")).join("\n")}`)
    .join("\n\n");
  expect(results.violations, details).toEqual([]);
}
