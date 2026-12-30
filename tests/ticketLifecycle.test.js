const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { afterEach, describe, it } = require("node:test");

const { createTicketStore } = require("../src/services/ticketStore");
const {
  buildClosedTicketControls,
  buildGracePeriodEmbed,
  buildMemberAddedEmbed,
  buildTicketChannelName,
  buildTicketStatusEmbed,
  buildTicketWelcomeEmbed,
  canAccessTicketControls,
  consumePendingManualBuyerName,
  grantPendingTicketsAccess,
  hasTicketPingRole,
  normalizeDiscordUserId,
  setPendingManualBuyerName,
} = require("../src/services/ticketService");
const {
  DEFAULT_ROLE_NAME,
  buildTicketPingRoleOptions,
} = require("../scripts/setup-ticket-ping-role");
const { canBackupChannel } = require("../src/commands/ticket");
const { PermissionFlagsBits } = require("discord.js");

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

describe("sl-helper ticket lifecycle", () => {
  const tempDirs = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempStorePath() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sl-helper-repo-test-"));
    tempDirs.push(dir);
    return path.join(dir, "tickets.json");
  }

  it("persists open, grace, reopen, and archive transitions across restarts", () => {
    const dbPath = makeTempStorePath();
    const t0 = 1_700_000_000_000;

    const store1 = createTicketStore(dbPath);
    store1.upsertOpenTicket({
      channelId: "ch-1",
      guildId: "g-1",
      creatorId: "u-1",
      ticketCode: "C202648F",
      categoryKey: "commission",
      openCategoryId: "cat-active",
      originalName: "🎫・sl-c202648f",
      now: t0,
    });

    // Touch activity on day 5
    const day5 = t0 + 5 * 24 * 60 * 60 * 1000;
    assert.equal(store1.touchActivity("ch-1", day5), true);

    // Not idle-expired on day 8
    const day8 = t0 + 8 * 24 * 60 * 60 * 1000;
    assert.equal(store1.findExpiredOpenTickets(SEVEN_DAYS_MS, day8).length, 0);

    // Expired on day 12 (7 days after day 5)
    const day12 = day5 + SEVEN_DAYS_MS;
    assert.equal(store1.findExpiredOpenTickets(SEVEN_DAYS_MS, day12).length, 1);

    // Move to CLOSED_GRACE
    const graceEndsAt = day12 + TWENTY_FOUR_HOURS_MS;
    store1.markClosedGrace({
      channelId: "ch-1",
      creatorId: "u-1",
      openCategoryId: "cat-active",
      closedCategoryId: "cat-closed",
      originalName: "🎫・sl-c202648f",
      graceEndsAt,
      graceMessageId: "msg-grace",
      closeReason: "Idle 7 hari",
      closeSource: "AUTO_IDLE_7D",
      now: day12,
    });

    // Simulated bot restart with fresh store instance reading same tickets.json
    const store2 = createTicketStore(dbPath);
    const loaded = store2.getTicket("ch-1");
    assert.ok(loaded);
    assert.equal(loaded.status, "CLOSED_GRACE");
    assert.equal(loaded.graceEndsAt, graceEndsAt);
    assert.equal(store2.findExpiredGraceTickets(graceEndsAt - 1).length, 0);
    assert.equal(store2.findExpiredGraceTickets(graceEndsAt).length, 1);

    // Reopen resets to OPEN
    const reopened = store2.markReopened("ch-1", day12 + 60_000);
    assert.equal(reopened.status, "OPEN");
    assert.equal(reopened.graceEndsAt, null);
    assert.equal(reopened.lastActivityAt, day12 + 60_000);

    // Archive locks final state
    const archived = store2.markArchived("ch-1", day12 + 120_000);
    assert.equal(archived.status, "ARCHIVED");
    assert.equal(store2.markReopened("ch-1", day12 + 180_000), null);
  });

  it("marks accepted/handed-over tickets as CONVERTED so idle sweeper ignores them", () => {
    const dbPath = makeTempStorePath();
    const store = createTicketStore(dbPath);
    const t0 = 1_700_000_000_000;

    store.upsertOpenTicket({
      channelId: "ch-prj",
      guildId: "g-1",
      creatorId: "u-2",
      ticketCode: "PRJ1",
      now: t0,
    });

    assert.equal(store.markConverted("ch-prj", t0 + 1000), true);
    assert.equal(store.findExpiredOpenTickets(SEVEN_DAYS_MS, t0 + 10 * SEVEN_DAYS_MS).length, 0);
  });

  it("builds client-friendly grace period embed without internal jargon and puts Reopen / Archive Now in /controls", () => {
    const graceEndsAt = 1_700_086_400_000;
    const embed = buildGracePeriodEmbed({
      creatorId: "u-1",
      graceEndsAt,
      reason: "Selesai",
      closeSource: "MANUAL",
    }).toJSON();

    assert.equal(embed.title, "🔒 Tiket Telah Ditutup");
    assert.ok(embed.description.includes("tim kami"));
    assert.ok(embed.description.includes("<t:1700086400:R>"));
    assert.ok(embed.description.includes("<t:1700086400:F>"));
    assert.ok(!embed.description.includes("Closed Tickets"));
    assert.ok(!embed.description.includes("Read-Only"));
    assert.ok(embed.fields.some((f) => f.name === "Alasan Penutupan" && f.value === "Selesai"));

    const graceRow = buildClosedTicketControls(true).toJSON();
    assert.deepEqual(
      graceRow.components.map((c) => c.custom_id),
      ["ticket_reopen", "ticket_archive_now", "ticket_transcript", "closed_ticket_delete"]
    );

    const archivedRow = buildClosedTicketControls(false).toJSON();
    assert.deepEqual(
      archivedRow.components.map((c) => c.custom_id),
      ["ticket_transcript", "closed_ticket_delete"]
    );
  });

  it("builds Ticket Ping role payload with Allow anyone to @mention = OFF", () => {
    const opts = buildTicketPingRoleOptions();
    assert.equal(opts.name, DEFAULT_ROLE_NAME);
    assert.equal(opts.mentionable, false);
    assert.equal(opts.hoist, false);
    assert.equal(opts.permissions, 0n);
  });

  it("builds formatted embed for /ticket status", () => {
    const t0 = 1_700_000_000_000;
    const embed = buildTicketStatusEmbed(
      {
        ticketCode: "60C1EF65",
        status: "OPEN",
        creatorId: "u-1",
        lastActivityAt: t0,
      },
      SEVEN_DAYS_MS
    ).toJSON();

    assert.equal(embed.title, "🎫 STATUS TIKET [60C1EF65]");
    assert.ok(embed.fields.some((f) => f.name.includes("Kode Tiket") && f.value === "`60C1EF65`"));
    assert.ok(embed.fields.some((f) => f.name.includes("Auto-Close") && f.value.includes("<t:1700604800:R>")));
  });

  it("allows /ticket backup only for closed or completed channels", () => {
    assert.equal(
      canBackupChannel({ name: "🎫・sl-abc", parent: { name: "🎫・ACTIVE TICKETS" } }, { status: "OPEN" }),
      false
    );
    assert.equal(
      canBackupChannel({ name: "🔒・sl-abc", parent: { name: "📁・CLOSED TICKETS" } }, { status: "CLOSED_GRACE" }),
      true
    );
    assert.equal(
      canBackupChannel({ name: "📁・prj-demo", parent: { name: "📁・COMPLETED PROJECTS" } }, null),
      true
    );
  });

  it("grants ticket access to Manage Channels, Administrator, or Ticket Ping role only", async () => {
    const pingRoleId = "role-ticket-ping";
    const otherRoleId = "role-other";

    const perms = (...flags) => ({
      has: (flag) => flags.includes(flag),
    });

    assert.equal(
      await hasTicketPingRole({ roles: { cache: new Set([pingRoleId]) } }, null, pingRoleId),
      true
    );
    assert.equal(
      await hasTicketPingRole({ roles: [pingRoleId] }, null, pingRoleId),
      true
    );
    assert.equal(
      await hasTicketPingRole({ roles: { cache: new Set([otherRoleId]) } }, null, pingRoleId),
      false
    );

    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(), member: { roles: { cache: new Set([pingRoleId]) } } },
        pingRoleId
      ),
      true
    );
    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(PermissionFlagsBits.ManageChannels), member: { roles: { cache: new Set([otherRoleId]) } } },
        pingRoleId
      ),
      true
    );
    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(PermissionFlagsBits.Administrator), member: { roles: { cache: new Set() } } },
        pingRoleId
      ),
      true
    );
    assert.equal(
      await canAccessTicketControls(
        { memberPermissions: perms(), member: { roles: { cache: new Set([otherRoleId]) } } },
        pingRoleId
      ),
      false
    );
  });

  it("keeps standard sl-<code> channel format while tracking buyer_name and validating Discord user IDs", () => {
    assert.equal(buildTicketChannelName("8f3a1b2c"), "🎫・sl-8f3a1b2c");
    assert.equal(buildTicketChannelName("8f3a1b2c", "Order Map #1"), "🎫・sl-8f3a1b2c");

    assert.equal(normalizeDiscordUserId("123456789012345678"), "123456789012345678");
    assert.equal(normalizeDiscordUserId("<@!123456789012345678>"), "123456789012345678");
    assert.equal(normalizeDiscordUserId("abc123"), null);
    assert.equal(normalizeDiscordUserId("12345"), null);

    setPendingManualBuyerName("staff-1", "user-1", "Budi Studio");
    assert.equal(consumePendingManualBuyerName("staff-1", "user-1"), "Budi Studio");
    assert.equal(consumePendingManualBuyerName("staff-1", "user-1"), "");

    const statusEmbed = buildTicketStatusEmbed(
      {
        ticketCode: "8F3A1B2C",
        status: "OPEN",
        creatorId: "u-1",
        buyerName: "Budi Studio",
        extraUserIds: ["u-2", "u-3"],
        pendingUserIds: ["u-3"],
        lastActivityAt: 1_700_000_000_000,
      },
      SEVEN_DAYS_MS
    ).toJSON();

    assert.ok(statusEmbed.fields.some((f) => f.name.includes("Buyer") && f.value === "`Budi Studio`"));
    assert.ok(
      statusEmbed.fields.some(
        (f) =>
          f.name.includes("Akses Tambahan") &&
          f.value.includes("<@u-2>") &&
          f.value.includes("<@u-3> *(pending join)*")
      )
    );
  });

  it("tracks extra ticket members and auto-grants access on join", async () => {
    const dbPath = makeTempStorePath();
    const store = createTicketStore(dbPath);
    const t0 = 1_700_000_000_000;

    store.upsertOpenTicket({
      channelId: "ch-shared",
      guildId: "g-1",
      creatorId: "u-owner",
      ticketCode: "SHR1",
      buyerName: "Tim Buyer",
      now: t0,
    });

    store.addExtraUser("ch-shared", "u-helper", { pendingJoin: true });
    assert.deepEqual(store.getTicket("ch-shared").extraUserIds, ["u-helper"]);
    assert.deepEqual(store.getTicket("ch-shared").pendingUserIds, ["u-helper"]);

    const calls = [];
    const channel = {
      id: "ch-shared",
      parent: { name: "🎫 ｜ ACTIVE TICKETS" },
      isTextBased: () => true,
      isVoiceBased: () => false,
      permissionOverwrites: {
        edit: async (userId, perms) => {
          calls.push({ userId, perms });
        },
      },
      send: async () => {},
    };

    const granted = await grantPendingTicketsAccess(
      {
        id: "u-helper",
        guild: {
          id: "g-1",
          channels: { fetch: async () => channel },
        },
      },
      store
    );

    assert.deepEqual(granted, [{ channelId: "ch-shared", status: "OPEN" }]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].userId, "u-helper");
    assert.equal(calls[0].perms.ViewChannel, true);
    assert.equal(calls[0].perms.SendMessages, true);
    assert.deepEqual(store.getTicket("ch-shared").pendingUserIds, []);

    store.removeExtraUser("ch-shared", "u-helper");
    assert.deepEqual(store.getTicket("ch-shared").extraUserIds, []);

    const addedEmbed = buildMemberAddedEmbed({
      targetUserId: "u-helper",
      isReadOnlyChannel: false,
    }).toJSON();
    assert.equal(addedEmbed.title, "Akses Channel Ditambahkan");
    assert.ok(addedEmbed.description.includes("<@u-helper>"));
    assert.ok(addedEmbed.description.includes("tim kami"));
    assert.ok(!addedEmbed.description.includes("u-staff"));

    const readOnlyEmbed = buildMemberAddedEmbed({
      targetUserId: "u-helper",
      isReadOnlyChannel: true,
    }).toJSON();
    assert.ok(readOnlyEmbed.description.includes("read-only"));
  });

  it("distinguishes self-created and staff-created ticket welcome embeds without emojis", () => {
    const type = { id: "commission", label: "Order Project", color: 0x3498db };
    const user = { id: "u-client", tag: "client#0001" };

    const selfEmbed = buildTicketWelcomeEmbed({
      user,
      type,
      ticketCode: "6d976a69",
      formData: { subject: "Map baru" },
      createdByStaff: false,
    }).toJSON();
    assert.ok(selfEmbed.description.includes("terima kasih telah membuka tiket"));
    assert.ok(selfEmbed.fields.some((f) => f.name === "Pembuat Tiket"));
    assert.ok(!selfEmbed.fields.some((f) => f.name === "Klien"));

    const manualEmbed = buildTicketWelcomeEmbed({
      user,
      type,
      ticketCode: "6d976a69",
      buyerName: "Budi",
      formData: { subject: "Map baru" },
      createdByStaff: true,
    }).toJSON();
    assert.ok(manualEmbed.description.includes("telah dibuatkan oleh **tim kami**"));
    assert.ok(manualEmbed.fields.some((f) => f.name === "Klien"));
    assert.ok(!manualEmbed.fields.some((f) => f.name === "Pembuat Tiket"));
    assert.ok(manualEmbed.fields.some((f) => f.name === "Buyer" && f.value === "`Budi`"));
  });

  it("auto-grants channel access for pending OPEN, CLOSED_GRACE, and active CONVERTED tickets on join", async () => {
    const dbPath = makeTempStorePath();
    const store = createTicketStore(dbPath);
    const t0 = 1_700_000_000_000;

    store.upsertOpenTicket({
      channelId: "ch-open",
      guildId: "g-1",
      creatorId: "u-new",
      ticketCode: "OPEN1",
      creatorPendingJoin: true,
      now: t0,
    });
    store.upsertOpenTicket({
      channelId: "ch-grace",
      guildId: "g-1",
      creatorId: "u-new",
      ticketCode: "GRACE1",
      creatorPendingJoin: true,
      now: t0,
    });
    store.markClosedGrace({
      channelId: "ch-grace",
      creatorId: "u-new",
      graceEndsAt: t0 + TWENTY_FOUR_HOURS_MS,
      now: t0 + 1000,
    });
    store.upsertOpenTicket({
      channelId: "ch-prj-active",
      guildId: "g-1",
      creatorId: "u-new",
      ticketCode: "PRJ1",
      creatorPendingJoin: true,
      now: t0,
    });
    store.markConverted("ch-prj-active", t0 + 1000);
    store.upsertOpenTicket({
      channelId: "ch-prj-done",
      guildId: "g-1",
      creatorId: "u-new",
      ticketCode: "PRJ2",
      creatorPendingJoin: true,
      now: t0,
    });
    store.markConverted("ch-prj-done", t0 + 1000);
    store.upsertOpenTicket({
      channelId: "ch-arch",
      guildId: "g-1",
      creatorId: "u-new",
      ticketCode: "ARCH1",
      creatorPendingJoin: true,
      now: t0,
    });
    store.markArchived("ch-arch", t0 + 1000);

    const calls = [];
    const makeChannel = (id, parentName) => ({
      id,
      parent: { name: parentName },
      isTextBased: () => true,
      isVoiceBased: () => false,
      permissionOverwrites: {
        edit: async (userId, perms) => {
          calls.push({ id, userId, perms });
        },
      },
      send: async () => {},
    });

    const channels = new Map([
      ["ch-open", makeChannel("ch-open", "🎫 ｜ ACTIVE TICKETS")],
      ["ch-grace", makeChannel("ch-grace", "🔒 ｜ CLOSED TICKETS")],
      ["ch-prj-active", makeChannel("ch-prj-active", "🚀 ｜ ACTIVE PROJECTS")],
      ["ch-prj-done", makeChannel("ch-prj-done", "📁 ｜ COMPLETED PROJECTS")],
      ["ch-arch", makeChannel("ch-arch", "🔒 ｜ CLOSED TICKETS")],
    ]);

    const member = {
      id: "u-new",
      guild: {
        id: "g-1",
        channels: {
          fetch: async (id) => channels.get(id) || null,
        },
      },
    };

    const granted = await grantPendingTicketsAccess(member, store);
    assert.deepEqual(
      granted.map((g) => g.channelId),
      ["ch-open", "ch-grace", "ch-prj-active"]
    );

    const openCall = calls.find((c) => c.id === "ch-open");
    assert.equal(openCall.perms.ViewChannel, true);
    assert.equal(openCall.perms.SendMessages, true);

    const graceCall = calls.find((c) => c.id === "ch-grace");
    assert.equal(graceCall.perms.ViewChannel, true);
    assert.equal(graceCall.perms.SendMessages, false);

    const prjCall = calls.find((c) => c.id === "ch-prj-active");
    assert.equal(prjCall.perms.ViewChannel, true);
    assert.equal(prjCall.perms.SendMessages, true);

    assert.equal(store.getTicket("ch-open").creatorPendingJoin, false);
    assert.equal(store.getTicket("ch-grace").creatorPendingJoin, false);
    assert.equal(store.getTicket("ch-prj-active").creatorPendingJoin, false);
    assert.equal(store.getTicket("ch-prj-done").creatorPendingJoin, true);
  });
});
