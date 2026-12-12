import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { handle, type Cfg } from "../mcp";

type ProjectRow = {
  id: number;
  customer_id: number | null;
  project_number: string | null;
  name: string;
  description: string | null;
  status: string;
  hourly_rate_cents?: number | null;
  budget_minutes?: number | null;
  budget_cents?: number | null;
  starts_on: string | null;
  ends_on: string | null;
};

type TimeRow = {
  id: number;
  entry_date: string;
  project_id: number | null;
  customer_id: number | null;
  started_at: string | null;
  ended_at: string | null;
  duration_minutes: number | null;
  description: string | null;
  billable: number;
  billed: boolean;
  approved_at: string | null;
  source_entry_id: number | null;
};

let projects: ProjectRow[] = [];
let entries: TimeRow[] = [];
let nextId = 100;

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    if (req.headers.get("authorization") !== "Bearer bk.test-token") {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const { pathname } = new URL(req.url);
    if (req.method === "GET" && pathname === "/api/projects") {
      return Response.json(projects);
    }
    if (req.method === "GET" && pathname === "/api/time-entries") {
      return Response.json(entries);
    }
    if (req.method === "POST" && pathname === "/api/time-entries") {
      const b = (await req.json()) as Record<string, any>;
      const row: TimeRow = {
        id: ++nextId,
        entry_date: b.entry_date,
        project_id: b.project_id ?? null,
        customer_id: b.customer_id ?? null,
        started_at: b.started_at ?? null,
        ended_at: b.ended_at ?? null,
        duration_minutes: b.duration_minutes ?? null,
        description: b.description ?? null,
        billable: b.billable ?? 1,
        billed: false,
        approved_at: null,
        source_entry_id: null,
      };
      entries = [row, ...entries];
      return Response.json(row, { status: 201 });
    }
    const match = pathname.match(/^\/api\/time-entries\/(\d+)$/);
    if (match) {
      const id = Number(match[1]);
      const idx = entries.findIndex((e) => e.id === id);
      if (idx === -1) return Response.json({ error: "not_found" }, { status: 404 });
      const cur = entries[idx];
      if (cur.approved_at != null || cur.source_entry_id != null || cur.billed) {
        return Response.json({ error: "locked" }, { status: 409 });
      }
      if (req.method === "PATCH") {
        const b = (await req.json()) as Record<string, any>;
        entries[idx] = { ...cur, ...b };
        return Response.json(entries[idx]);
      }
      if (req.method === "DELETE") {
        entries.splice(idx, 1);
        return Response.json({ ok: true });
      }
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
});

afterAll(() => server.stop(true));

const cfg: Cfg = { url: server.url.href.replace(/\/$/, ""), token: "bk.test-token" };
const rpc = (method: string, params?: unknown) =>
  handle(() => cfg, { jsonrpc: "2.0", id: 1, method, params });

async function callTool(name: string, args: Record<string, unknown>): Promise<[boolean, any]> {
  const res = await rpc("tools/call", { name, arguments: args });
  const text = res!.result.content[0].text;
  return res!.result.isError ? [false, text] : [true, JSON.parse(text)];
}

beforeEach(() => {
  nextId = 100;
  projects = [
    {
      id: 1,
      customer_id: 10,
      project_number: "P-01",
      name: "Clankbook Frontend",
      description: "Svelte 5 App",
      status: "active",
      hourly_rate_cents: 12000,
      budget_minutes: 6000,
      budget_cents: 1200000,
      starts_on: "2026-01-01",
      ends_on: null,
    },
    {
      id: 2,
      customer_id: 20,
      project_number: "P-02",
      name: "Legacy Migration",
      description: "Completed SQLite move",
      status: "completed",
      starts_on: "2025-01-01",
      ends_on: "2025-12-31",
    },
  ];
  entries = [
    {
      id: 10,
      entry_date: "2026-06-10",
      project_id: 1,
      customer_id: 10,
      started_at: "2026-06-10T09:00:00",
      ended_at: "2026-06-10T11:30:00",
      duration_minutes: 150,
      description: "MCP Stundenbuchung",
      billable: 1,
      billed: false,
      approved_at: null,
      source_entry_id: null,
    },
    {
      id: 11,
      entry_date: "2026-06-05",
      project_id: 1,
      customer_id: 10,
      started_at: null,
      ended_at: null,
      duration_minutes: 60,
      description: "Internes Daily",
      billable: 0,
      billed: false,
      approved_at: null,
      source_entry_id: null,
    },
    {
      id: 12,
      entry_date: "2026-05-20",
      project_id: 2,
      customer_id: 20,
      started_at: null,
      ended_at: null,
      duration_minutes: 120,
      description: "Abgerechnete Migration",
      billable: 1,
      billed: true,
      approved_at: "2026-05-31T18:00:00Z",
      source_entry_id: null,
    },
  ];
});

describe("MCP time-tracking tools", () => {
  test("tools/list advertises all invoice, company, DATEV and time-tracking tools", async () => {
    const res = await rpc("tools/list");
    const names = res!.result.tools.map((t: any) => t.name);
    expect(names).toEqual([
      "find_invoices",
      "add_invoice",
      "attach_document",
      "list_companies",
      "save_company",
      "export_datev",
      "list_projects",
      "list_time_entries",
      "add_time_entry",
      "update_time_entry",
      "delete_time_entry",
    ]);
    // Strict MCP clients (Google Gemini / Antigravity, OpenAI) require scalar JSON Schema
    // `type` strings rather than union arrays like ["integer", "null"].
    for (const tool of res!.result.tools) {
      expect(typeof tool.inputSchema.type).toBe("string");
      for (const prop of Object.values(tool.inputSchema.properties ?? {}) as any[]) {
        expect(typeof prop.type).toBe("string");
      }
    }
  });

  test("list_projects filters by query, customer_id, status and active flag", async () => {
    const [ok1, active] = await callTool("list_projects", { active: true });
    expect(ok1).toBe(true);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ id: 1, name: "Clankbook Frontend", hourly_rate_cents: 12000 });

    const [ok2, archived] = await callTool("list_projects", { active: false });
    expect(ok2).toBe(true);
    expect(archived.map((p: any) => p.id)).toEqual([2]);
    expect("hourly_rate_cents" in archived[0]).toBe(false);

    const [ok3, byQuery] = await callTool("list_projects", { query: "sqlite" });
    expect(ok3).toBe(true);
    expect(byQuery.map((p: any) => p.id)).toEqual([2]);

    const [ok4, byCust] = await callTool("list_projects", { customer_id: 10, status: "active" });
    expect(ok4).toBe(true);
    expect(byCust.map((p: any) => p.id)).toEqual([1]);
  });

  test("list_time_entries filters and calculates totals accurately", async () => {
    const [okAll, all] = await callTool("list_time_entries", {});
    expect(okAll).toBe(true);
    expect(all).toMatchObject({
      total: 3,
      total_minutes: 330,
      total_hours: 5.5,
      billable_minutes: 270,
      billable_hours: 4.5,
    });
    expect(all.entries.find((e: any) => e.id === 12)).toMatchObject({
      billed: true,
      approved: true,
      locked: true,
    });

    const [okFiltered, filtered] = await callTool("list_time_entries", {
      project_id: 1,
      date_from: "2026-06-01",
      date_to: "2026-06-30",
      billable: true,
      billed: false,
      query: "stunden",
    });
    expect(okFiltered).toBe(true);
    expect(filtered).toMatchObject({ total: 1, total_minutes: 150, total_hours: 2.5 });
    expect(filtered.entries[0].id).toBe(10);

    const [okBilled, billed] = await callTool("list_time_entries", { billed: true });
    expect(okBilled).toBe(true);
    expect(billed.entries.map((e: any) => e.id)).toEqual([12]);
  });

  test("add_time_entry converts hours, auto-fills customer_id, supports HH:MM and guards duplicates", async () => {
    const [ok1, created] = await callTool("add_time_entry", {
      entry_date: "2026-06-12",
      project_id: 1,
      hours: 1.5,
      description: "API Integration",
    });
    expect(ok1).toBe(true);
    expect(created).toMatchObject({
      created: true,
      entry: {
        entry_date: "2026-06-12",
        project_id: 1,
        customer_id: 10,
        duration_minutes: 90,
        hours: 1.5,
        billable: true,
      },
    });

    // Duplicate refused unless allow_duplicate is set.
    const [okDup, dup] = await callTool("add_time_entry", {
      entry_date: "2026-06-12",
      project_id: 1,
      duration_minutes: 90,
      description: " api integration ",
    });
    expect(okDup).toBe(true);
    expect(dup.created).toBe(false);
    expect(dup.duplicate_of).toHaveLength(1);

    const [okAllow, forced] = await callTool("add_time_entry", {
      entry_date: "2026-06-12",
      project_id: 1,
      duration_minutes: 90,
      description: "API Integration",
      allow_duplicate: true,
    });
    expect(okAllow).toBe(true);
    expect(forced.created).toBe(true);

    // HH:MM start/end computes duration_minutes automatically.
    const [okRange, ranged] = await callTool("add_time_entry", {
      entry_date: "2026-06-13",
      started_at: "08:15",
      ended_at: "10:00",
      description: "Workshop",
      billable: false,
    });
    expect(okRange).toBe(true);
    expect(ranged.entry).toMatchObject({
      started_at: "2026-06-13T08:15:00",
      ended_at: "2026-06-13T10:00:00",
      duration_minutes: 105,
      hours: 1.75,
      billable: false,
    });

    // Validation errors return isError: true.
    expect((await callTool("add_time_entry", { entry_date: "13.06.2026", hours: 1 }))[0]).toBe(false);
    expect((await callTool("add_time_entry", { entry_date: "2026-06-13" }))[0]).toBe(false);
    expect((await callTool("add_time_entry", { entry_date: "2026-06-13", started_at: "12:00", ended_at: "10:00" }))[0]).toBe(false);
  });

  test("update_time_entry and delete_time_entry work on open entries and respect locked entries", async () => {
    const [okUpd, upd] = await callTool("update_time_entry", {
      id: 10,
      hours: 3,
      description: "MCP Stundenbuchung + Tests",
      billable: false,
    });
    expect(okUpd).toBe(true);
    expect(upd.entry).toMatchObject({
      id: 10,
      duration_minutes: 180,
      hours: 3,
      description: "MCP Stundenbuchung + Tests",
      billable: false,
    });

    // Empty update rejected client-side.
    expect((await callTool("update_time_entry", { id: 10 }))[0]).toBe(false);

    // Locked (billed/approved) entry returns 409 error.
    const [okLockedPatch, errPatch] = await callTool("update_time_entry", { id: 12, hours: 1 });
    expect(okLockedPatch).toBe(false);
    expect(errPatch).toContain("409 locked");

    const [okLockedDel, errDel] = await callTool("delete_time_entry", { id: 12 });
    expect(okLockedDel).toBe(false);
    expect(errDel).toContain("409 locked");

    // Unlocked entry deletes cleanly.
    const [okDel, del] = await callTool("delete_time_entry", { id: 11 });
    expect(okDel).toBe(true);
    expect(del).toEqual({ deleted: true, id: 11 });
    expect(entries.some((e) => e.id === 11)).toBe(false);
  });

  test("standalone stdio transport works over stdin/stdout with readline", async () => {
    const p = Bun.spawn(["bun", `${import.meta.dir}/../mcp.ts`], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", CLANKBOOK_URL: cfg.url, CLANKBOOK_TOKEN: cfg.token },
    });
    const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    const note = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" });
    const list = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    p.stdin.write(`${init}\r\n${note}\nnot-json\n${list}\n`);
    p.stdin.end();
    const lines = (await new Response(p.stdout).text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.map((m: any) => m.id)).toEqual([1, null, 2]);
    expect(lines[0].result.serverInfo.name).toBe("clankbook");
    expect(lines[1].error.code).toBe(-32700);
    expect(lines[2].result.tools).toHaveLength(11);
  });
});
