import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import {
  buildMddValidationApplyPrompt,
  systemSpecGraphSchema,
} from "@theforge/shared-types";
import {
  buildMddV2ValidationResponse,
  collectDeterministicMddV2Findings,
  runAiMddV2Validation,
} from "./mdd-v2-validate.util.js";
import type { InvokableLlm } from "./mdd-llm-retry.util.js";

describe("mdd-v2-validate.util", () => {
  it("collectDeterministicMddV2Findings detecta errores de FK colgante y readiness en 0ms", () => {
    const brokenSpec = systemSpecGraphSchema.parse({
      projectName: "BrokenDemo",
      summary: "Sistema con FK rota",
      entities: [
        {
          name: "Membership",
          tableName: "memberships",
          primaryKey: "id",
          fields: [
            { name: "id", type: "UUID", required: true, constraints: [] },
            {
              name: "tenant_id",
              type: "UUID",
              required: true,
              constraints: [{ type: "foreign_key", reference: { entity: "GhostTenant", field: "id" } }],
            },
          ],
        },
      ],
    });

    const det = collectDeterministicMddV2Findings(brokenSpec, "HIGH");
    assert.equal(det.ok, false);
    assert.ok(det.findings.some((f) => f.severity === "high" && f.source === "deterministic"));
  });

  it("runAiMddV2Validation + buildMddV2ValidationResponse fusiona hallazgos ordenados por severidad", async () => {
    const validSpec = systemSpecGraphSchema.parse({
      projectName: "CleanSaaS",
      summary: "SaaS multi-tenant",
      entities: [
        {
          name: "Membership",
          tableName: "memberships",
          primaryKey: "id",
          fields: [
            { name: "id", type: "UUID", required: true, constraints: [{ type: "unique" }] },
            { name: "tenant_id", type: "UUID", required: true, constraints: [{ type: "index" }] },
          ],
        },
      ],
    });

    const fakeLlm = {
      invoke: async () =>
        new AIMessage(
          JSON.stringify({
            summary: "Se detectaron 2 mejoras de integridad y alcance.",
            findings: [
              {
                category: "out_of_scope",
                severity: "low",
                title: "Módulo Billing no pedido en BRD",
                description: "El BRD no menciona facturación en v1.",
                suggestion: "Eliminar módulo Billing del alcance v1.",
                refs: ["Billing"],
              },
              {
                category: "security_data",
                severity: "high",
                title: "Falta @@unique([tenant_id, user_id]) en Membership",
                description: "Permite membresías duplicadas por tenant.",
                suggestion: "Agregar constraint unique compuesto [tenant_id, user_id].",
                refs: ["Membership"],
              },
            ],
          }),
        ),
    } as unknown as InvokableLlm;

    const det = collectDeterministicMddV2Findings(validSpec, "HIGH");
    const ai = await runAiMddV2Validation({
      llm: fakeLlm,
      spec: validSpec,
      brdContent: "BRD mínimo multi-tenant",
    });
    const res = buildMddV2ValidationResponse({ deterministic: det, ai });

    assert.equal(res.usedLlm, true);
    assert.equal(res.aiCount, 2);
    assert.equal(res.findings[0]?.severity, "high");
    assert.equal(res.findings[0]?.title, "Falta @@unique([tenant_id, user_id]) en Membership");
    assert.equal(res.ok, false);
  });

  it("buildMddValidationApplyPrompt formatea checkboxes seleccionados y notas adicionales", () => {
    const prompt = buildMddValidationApplyPrompt(
      [
        {
          category: "security_data",
          title: "Usar @@unique en Membership",
          description: "Evita duplicados",
          suggestion: "Cambiar @@index a @@unique([tenant_id, user_id])",
          refs: ["Membership"],
        },
      ],
      "Separar DATABASE_URL y DB_SERVICE_ROLE",
    );

    assert.match(prompt, /\[Seguridad \/ Datos\] Usar @@unique en Membership \[Membership\]/);
    assert.match(prompt, /Notas adicionales del usuario:/);
    assert.match(prompt, /DB_SERVICE_ROLE/);
    assert.equal(buildMddValidationApplyPrompt([], "   "), "");
  });
});
