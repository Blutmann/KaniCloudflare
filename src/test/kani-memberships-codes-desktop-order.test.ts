import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

describe("Panel admin Códigos y Membresías — orden desktop en .v2-memberships-unified-card", () => {
  const root = process.cwd();
  const v2Css = fs.readFileSync(path.join(root, "src/components/kani/v2/v2.css"), "utf-8");
  const lgCss = fs.readFileSync(
    path.join(root, "src/components/kani/experimental/liquid-glass-admin.css"),
    "utf-8",
  );

  it("en v2.css (@media min-width: 768px) ubica el panel de filtros arriba (order: 1) y el resumen abajo (order: 3)", () => {
    expect(v2Css).toContain(".v2-memberships-unified-card > .v2-memberships-filter-panel--embedded {\n    order: 1;\n  }");
    expect(v2Css).toContain(".v2-memberships-unified-card > .v2-memberships-card-divider {\n    order: 2;\n  }");
    expect(v2Css).toContain(".v2-memberships-unified-card > .v2-memberships-summary-card {\n    order: 3;");
  });

  it("en liquid-glass-admin.css (@media min-width: 768px) ubica el panel de filtros arriba (order: 1) y el resumen abajo (order: 3)", () => {
    expect(lgCss).toContain(
      'html[data-theme] body[data-lg-admin="true"] .v2-memberships-unified-card > .v2-memberships-filter-panel--embedded {\n    order: 1;\n  }',
    );
    expect(lgCss).toContain(
      'html[data-theme] body[data-lg-admin="true"] .v2-memberships-unified-card > .v2-memberships-card-divider {\n    order: 2;\n  }',
    );
    expect(lgCss).toContain(
      'html[data-theme] body[data-lg-admin="true"] .v2-memberships-unified-card > .v2-memberships-summary-card {\n    order: 3;\n  }',
    );
  });
});
