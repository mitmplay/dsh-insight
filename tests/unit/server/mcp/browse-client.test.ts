import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

// defaultConnect() is the one path that would spawn a real binary: mock the
// SDK pieces it touches so the wiring is asserted without any process.
const stdioSpies = vi.hoisted(() => ({
  transportOptions: [] as unknown[],
  connects: [] as unknown[],
}));
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: class {
    constructor(options: unknown) {
      stdioSpies.transportOptions.push(options);
    }
  },
}));
vi.mock("@modelcontextprotocol/sdk/client/index.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@modelcontextprotocol/sdk/client/index.js")
    >();
  return {
    ...actual,
    // Subclass so the fake-child helper keeps the real listTools/callTool; only a
    // connect() to the (send-less) mocked stdio transport is intercepted.
    Client: class extends actual.Client {
      override connect(transport: unknown) {
        if (typeof (transport as { send?: unknown }).send === "function") {
          return super.connect(transport as never);
        }
        stdioSpies.connects.push(transport);
        return Promise.resolve();
      }
    },
  };
});

import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BROWSE_CALL_TIMEOUT_MS,
  __resetBrowseClientForTests,
  callBrowse,
  resolveBrowseCommand,
  type BrowseClientDeps,
  type BrowseClientLike,
  type CallBrowseInput,
  type BrowseToolResult,
  type BrowseTransportLike,
} from "$lib/server/mcp/browse-client";

/** The image block must survive byte-identical (A3). */
const IMAGE_BLOCK = {
  type: "image",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  mimeType: "image/png",
} as const;

interface FakeChild {
  client: BrowseClientLike;
  transport: BrowseTransportLike;
  server: Server;
  stderr: PassThrough;
  /** Simulate the OS-level process exit: transport closes + stderr flush. */
  exit(stderr?: string): void;
}

/** Minimal `Transport` the production code attaches lifecycle hooks to. */
class FakeTransport extends EventEmitter implements BrowseTransportLike {
  stderr: PassThrough | null = new PassThrough();
  onclose?: () => void;
  onerror?: (error: Error) => void;
  send(): Promise<void> {
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.stderr?.end();
    return Promise.resolve();
  }
  start(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Build a fake `browse mcp` child: the SDK's real `Server` over
 * `InMemoryTransport.createLinkedPair()`. No real binary, no network.
 * `behaviour` lets a case override tool handlers / make a tool hang.
 */
async function makeFakeChild(
  behaviour: {
    tools?: Record<string, () => unknown>;
    hangTools?: Set<string>;
  } = {},
): Promise<FakeChild> {
  const server = new Server(
    { name: "fake-browse", version: "0.0.0" },
    { capabilities: { tools: {} } },
  );
  // Always advertise the real public contract; `behaviour.tools` only overrides handlers.
  const toolNames = [
    "status",
    "tabs",
    "execute",
    ...Object.keys(behaviour.tools ?? {}),
  ];
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...new Set(toolNames)].map((name) => ({
      name,
      description: `fake ${name}`,
      inputSchema: { type: "object" as const, properties: {} },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    if (behaviour.hangTools?.has(name)) {
      return (await new Promise<never>(() => {
        /* never resolves — simulates a stuck browse */
      })) as unknown as CallToolResult;
    }
    const custom = behaviour.tools?.[name];
    if (custom) return custom() as CallToolResult;
    return {
      content: [{ type: "text", text: `${name}:ok` }],
      structuredContent: { echo: name },
    } satisfies CallToolResult;
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  // The fake's "stderr" is what the production code reads for the tail.
  const stderr = new PassThrough();
  const transport = new FakeTransport();
  transport.stderr = stderr;
  await server.connect(serverSide);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "test-door", version: "0.0.0" });
  await client.connect(clientSide);
  return {
    client,
    transport,
    server,
    stderr,
    exit(extra?: string) {
      if (extra) stderr.write(extra);
      server.close();
      // The SDK Client observes the peer closing as an `onclose` on ITS transport,
      // not on ours. Fire the production hook directly, exactly like
      // StdioClientTransport does when the child's stdio streams end.
      transport.onclose?.();
    },
  };
}

function depsWithChild(
  child: FakeChild,
  overrides: Partial<BrowseClientDeps> = {},
): BrowseClientDeps {
  return {
    resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
    connect: vi.fn(async () => ({
      client: child.client,
      transport: child.transport,
    })),
    ...overrides,
  };
}

describe("browse-client — Face-side `browse mcp` child owner (ADR-0124)", () => {
  beforeEach(async () => {
    await __resetBrowseClientForTests();
  });
  afterEach(async () => {
    await __resetBrowseClientForTests();
  });

  it("case (1): ten concurrent first calls spawn exactly ONE child and all ten get answers (A4)", async () => {
    const child = await makeFakeChild();
    const connect = vi.fn(async () => ({
      client: child.client,
      transport: child.transport,
    }));
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect,
    };
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        callBrowse({ tool: "status", args: { i } }, deps),
      ),
    );
    expect(connect).toHaveBeenCalledTimes(1);
    expect(results).toHaveLength(10);
    for (const r of results) {
      expect(r.isError).toBeUndefined();
      expect(r.content).toEqual([{ type: "text", text: "status:ok" }]);
    }
  });

  it("case (2): an unknown tool returns isError listing the LIVE tool names (A6)", async () => {
    const child = await makeFakeChild();
    const r = await callBrowse({ tool: "nope" }, depsWithChild(child));
    expect(r.isError).toBe(true);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain('unknown tool "nope"');
    for (const name of ["status", "tabs", "execute"])
      expect(text).toContain(name);
  });

  it("case (3): child exit → in-flight call gets isError with the stderr tail; the NEXT call respawns (A5)", async () => {
    const first = await makeFakeChild();
    const second = await makeFakeChild();
    const children = [first, second];
    const connect = vi.fn(async () => {
      const child = children.shift() ?? second;
      return { client: child.client, transport: child.transport };
    });
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect,
    };

    // 1st call brings the child up.
    await callBrowse({ tool: "status" }, deps);
    expect(connect).toHaveBeenCalledTimes(1);

    // The in-flight call is rejected the moment the child exits, carrying the tail.
    first.stderr.write("Error: relay socket hung up\n");
    const inFlight = callBrowse({ tool: "execute", args: { code: "1" } }, deps);
    first.exit("Fatal: extension disconnected\n");
    const exited = await inFlight;
    expect(exited.isError).toBe(true);
    const text = (exited.content[0] as { text: string }).text;
    expect(text).toContain("extension disconnected");
    expect(text).toContain("relay socket hung up");

    // The NEXT call finds `dead` and respawns (connect count → 2).
    const after = await callBrowse({ tool: "status" }, deps);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(after.isError).toBeUndefined();
    expect(after.content).toEqual([{ type: "text", text: "status:ok" }]);
  });

  it("case (4): resolveBrowseCommand order — BROWSE_BIN (absolute+exists) → ~/.local/bin/browse → PATH → null; null → isError naming dsi-browse-setup (A7)", async () => {
    const exists = vi.fn(
      (p: string) => p === "/opt/browse" || p.endsWith("/.local/bin/browse"),
    );
    const which = vi.fn(() => null);
    // BROWSE_BIN wins when absolute + exists.
    expect(
      resolveBrowseCommand(
        { BROWSE_BIN: "/opt/browse", HOME: "/home/x" },
        { exists, which },
      ),
    ).toEqual({
      command: "/opt/browse",
      args: ["mcp"],
    });
    // Relative BROWSE_BIN is ignored → falls through to ~/.local/bin/browse.
    expect(
      resolveBrowseCommand(
        { BROWSE_BIN: "./browse", HOME: "/home/x" },
        { exists, which },
      )?.command,
    ).toBe("/home/x/.local/bin/browse");
    // Neither → PATH.
    expect(
      resolveBrowseCommand(
        { HOME: "/home/x" },
        { exists: () => false, which: () => "/usr/local/bin/browse" },
      )?.command,
    ).toBe("/usr/local/bin/browse");
    // Nothing anywhere → null.
    expect(
      resolveBrowseCommand(
        { HOME: "/home/x" },
        { exists: () => false, which: () => null },
      ),
    ).toBeNull();

    // null → honest isError.
    const r = await callBrowse(
      { tool: "status" },
      { resolveCommand: () => null, connect: vi.fn() },
    );
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toContain(
      "dsi-browse-setup on the Face",
    );
  });

  it("case (5): an image block arrives byte-identical; structuredContent and isError preserved as-is (A3)", async () => {
    const child = await makeFakeChild({
      tools: {
        execute: () => ({
          content: [{ type: "text", text: "shot" }, IMAGE_BLOCK],
          structuredContent: { w: 1200, h: 800 },
        }),
      },
    });
    const r = await callBrowse(
      { tool: "execute", args: { code: "screenshot" } },
      depsWithChild(child),
    );
    expect(r.isError).toBeUndefined();
    expect(r.content[1]).toEqual(IMAGE_BLOCK);
    expect((r.content[1] as { data: string }).data).toBe(IMAGE_BLOCK.data);
    expect(r.structuredContent).toEqual({ w: 1200, h: 800 });

    // isError from the child is preserved too (browse reports refusals this way).
    // The first child is still the live singleton — reset so the refusing one is spawned.
    await __resetBrowseClientForTests();
    const refusing = await makeFakeChild({
      tools: {
        status: () => ({
          content: [{ type: "text", text: "paired-offline" }],
          isError: true,
        }),
      },
    });
    const err = await callBrowse({ tool: "status" }, depsWithChild(refusing));
    expect(err.isError).toBe(true);
    expect(err.structuredContent).toBeUndefined();
    expect(err.content).toEqual([{ type: "text", text: "paired-offline" }]);
  });

  it("case (6): a tool that never answers resolves isError mentioning `timed out` once the injected timeout fires", async () => {
    const child = await makeFakeChild({ hangTools: new Set(["execute"]) });
    const r = await callBrowse(
      { tool: "execute", args: {} },
      depsWithChild(child, { timeoutMs: 30 }),
    );
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toMatch(/timed out/);
    expect(BROWSE_CALL_TIMEOUT_MS).toBe(240_000);
    expect(BROWSE_CALL_TIMEOUT_MS).toBeLessThan(300_000);
  });

  it("case (7): __resetBrowseClientForTests() between tests leaves no singleton leakage", async () => {
    const child = await makeFakeChild();
    const connect = vi.fn(async () => ({
      client: child.client,
      transport: child.transport,
    }));
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect,
    };
    await callBrowse({ tool: "status" }, deps);
    await __resetBrowseClientForTests();
    await callBrowse({ tool: "status" }, deps);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("edge: empty `tool` string → isError; `args` omitted → child receives `{}`", async () => {
    const empty = await callBrowse(
      { tool: "" },
      { resolveCommand: () => null },
    );
    expect(empty.isError).toBe(true);

    const child = await makeFakeChild();
    const seen: Array<Record<string, unknown>> = [];
    const orig = child.client.callTool.bind(child.client);
    child.client.callTool = (params) => {
      seen.push(params.arguments ?? { __none: true });
      return orig(params);
    };
    await callBrowse({ tool: "status" }, depsWithChild(child));
    expect(seen).toEqual([{}]);
  });

  it("edge: missing/blank/non-string `tool` (incl. a null input) → isError before any spawn", async () => {
    const connect = vi.fn();
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect,
    };
    for (const input of [
      undefined,
      null,
      { tool: "   " },
      { tool: 42 },
    ] as unknown as CallBrowseInput[]) {
      const r = await callBrowse(input, deps);
      expect(r.isError).toBe(true);
      expect((r.content[0] as { text: string }).text).toMatch(
        /`tool` must be a non-empty tool name/,
      );
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it('edge: a child that fails to START → isError "failed to start" (browse-missing vs other); the singleton is dead again so the next call retries', async () => {
    const missing = await callBrowse(
      { tool: "status" },
      { resolveCommand: () => null },
    );
    expect((missing.content[0] as { text: string }).text).toContain(
      "browse is not installed",
    );

    let attempts = 0;
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect: vi.fn(async () => {
        attempts++;
        throw attempts === 1 ? new Error("spawn ENOENT") : "not-an-Error";
      }),
    };
    const first = await callBrowse({ tool: "status" }, deps);
    expect(first.isError).toBe(true);
    expect((first.content[0] as { text: string }).text).toContain(
      "browse child failed to start: Error: spawn ENOENT",
    );
    // Non-Error rejections are stringified, and the failed start did not poison the singleton.
    const second = await callBrowse({ tool: "status" }, deps);
    expect(attempts).toBe(2);
    expect((second.content[0] as { text: string }).text).toBe(
      "browse child failed to start: not-an-Error",
    );
  });

  it('edge: listTools() throwing → isError "failed to list tools", singleton marked dead, next call respawns', async () => {
    const good = await makeFakeChild();
    const bad: BrowseClientLike = {
      listTools: () => Promise.reject(new Error("protocol break")),
      callTool: () => Promise.resolve({}),
      close: () => Promise.resolve(),
    };
    let n = 0;
    const connect = vi.fn(async () => ({
      client: ++n === 1 ? bad : good.client,
      transport: good.transport,
    }));
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect,
    };
    const r = await callBrowse({ tool: "status" }, deps);
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toContain(
      "browse child failed to list tools: Error: protocol break",
    );
    const ok = await callBrowse({ tool: "status" }, deps);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(ok.isError).toBeUndefined();
  });

  it('edge: callTool() rejecting (not a timeout) → isError "failed" carrying the error; timer/waiter cleaned up', async () => {
    const child = await makeFakeChild();
    let calls = 0;
    // Wrap (not spread — spread would drop the SDK Client's prototype methods).
    const flaky: BrowseClientLike = new Proxy(child.client, {
      get(target, prop, receiver) {
        if (prop === "callTool") {
          return () =>
            ++calls === 1
              ? Promise.reject(new Error("relay gone"))
              : target.callTool({ name: "status", arguments: {} });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const r = await callBrowse(
      { tool: "status" },
      {
        resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
        connect: async () => ({ client: flaky, transport: child.transport }),
        timeoutMs: 30,
      },
    );
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toBe(
      "browse status failed: Error: relay gone",
    );
    // The singleton stays alive: the next call goes straight to the child.
    const ok = await callBrowse(
      { tool: "status" },
      {
        resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
        connect: vi.fn(),
        timeoutMs: 30,
      },
    );
    expect(ok.content).toEqual([{ type: "text", text: "status:ok" }]);
  });

  it("edge: transport.onerror on the LIVE transport → stderr tail records it, singleton dead, next call respawns; hooks from a stale transport are ignored", async () => {
    const first = await makeFakeChild();
    const second = await makeFakeChild();
    const children = [first, second];
    const connect = vi.fn(async () => {
      const c = children.shift() ?? second;
      return { client: c.client, transport: c.transport };
    });
    const deps: BrowseClientDeps = {
      resolveCommand: () => ({ command: "/fake/browse", args: ["mcp"] }),
      connect,
    };
    await callBrowse({ tool: "status" }, deps);

    // Stale hooks (from a transport that is no longer the singleton's) are no-ops.
    const stale = first.transport;
    first.exit(); // marks dead (live onclose)
    const r = await callBrowse({ tool: "status" }, deps); // respawns second
    expect(connect).toHaveBeenCalledTimes(2);
    expect(r.isError).toBeUndefined();
    stale.onerror?.(new Error("stale error"));
    stale.onclose?.();
    const still = await callBrowse({ tool: "status" }, deps);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(still.isError).toBeUndefined();

    // The live transport erroring kills it and leaves a trace in the tail.
    second.transport.onerror?.(new Error("socket hang up"));
    const failed = await callBrowse({ tool: "status" }, deps);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(failed.isError).toBeUndefined();
  });

  it("edge: a transport whose stderr is null/absent attaches without touching streams", async () => {
    const child = await makeFakeChild();
    child.transport.stderr = null;
    const r = await callBrowse({ tool: "status" }, depsWithChild(child));
    expect(r.isError).toBeUndefined();
  });

  it('edge: default connect wiring — StdioClientTransport(`browse mcp`, stderr piped) + Client("dsi-face-door") connect to it', async () => {
    stdioSpies.transportOptions.length = 0;
    stdioSpies.connects.length = 0;
    const r = await callBrowse(
      { tool: "status" },
      {
        resolveCommand: () => ({ command: "/resolved/browse", args: ["mcp"] }),
      },
    );
    // The mocked client has no listTools → "failed to list tools", which still proves the wiring ran.
    expect(r.isError).toBe(true);
    expect(stdioSpies.transportOptions).toEqual([
      { command: "/resolved/browse", args: ["mcp"], stderr: "pipe" },
    ]);
    expect(stdioSpies.connects).toHaveLength(1);
    await __resetBrowseClientForTests();
  });

  it("edge: default seams — whichOnPath scans PATH (empty dirs skipped, non-executables skipped) and a default-args resolve falls through to null", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "browse-client-"));
    try {
      const bin = path.join(dir, "browse");
      const savedPath = process.env.PATH;
      try {
        process.env.PATH = "";
        // Empty PATH + no HOME + a non-existing absolute BROWSE_BIN → null via the REAL fs seams.
        expect(
          resolveBrowseCommand({ BROWSE_BIN: path.join(dir, "nope") }),
        ).toBeNull();
        expect(resolveBrowseCommand({ BROWSE_BIN: bin })).toBeNull(); // exists=false while not yet written
        writeFileSync(bin, "#!/bin/sh\n");
        expect(resolveBrowseCommand({ BROWSE_BIN: bin })).toEqual({
          command: bin,
          args: ["mcp"],
        });
        chmodSync(bin, 0o644);
        expect(resolveBrowseCommand({ BROWSE_BIN: bin })?.command).toBe(bin); // existsSync ignores the exec bit
        // PATH lookup: an empty segment and a dir without the binary are skipped.
        process.env.PATH = `${path.delimiter}${dir}`;
        chmodSync(bin, 0o755);
        expect(resolveBrowseCommand({})?.command).toBe(bin);
        chmodSync(bin, 0o644);
        expect(resolveBrowseCommand({})).toBeNull(); // present but not executable
      } finally {
        if (savedPath === undefined) delete process.env.PATH;
        else process.env.PATH = savedPath;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
