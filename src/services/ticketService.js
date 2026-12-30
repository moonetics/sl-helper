const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const { config } = require("../config");
const ticketStore = require("./ticketStore");

const DISCORD_MAX_CHANNELS_PER_CATEGORY = 50;
const inFlightChannels = new Set();
const MANUAL_BUYER_NAME_TTL_MS = 15 * 60 * 1000;
const pendingManualBuyerNames = new Map();

function buildTicketChannelName(ticketCode) {
  return `🎫・sl-${ticketCode}`;
}

function normalizeDiscordUserId(raw = "") {
  const cleaned = String(raw || "").replace(/[<@!>\s]/g, "");
  return /^\d{17,20}$/.test(cleaned) ? cleaned : null;
}

function setPendingManualBuyerName(staffUserId, targetUserId, buyerName = "") {
  const key = `${staffUserId}:${targetUserId}`;
  const trimmed = String(buyerName || "").trim();
  if (!trimmed) {
    pendingManualBuyerNames.delete(key);
    return;
  }
  pendingManualBuyerNames.set(key, {
    value: trimmed.slice(0, 80),
    expiresAt: Date.now() + MANUAL_BUYER_NAME_TTL_MS,
  });
}

function consumePendingManualBuyerName(staffUserId, targetUserId) {
  const key = `${staffUserId}:${targetUserId}`;
  const entry = pendingManualBuyerNames.get(key);
  pendingManualBuyerNames.delete(key);
  if (!entry || entry.expiresAt < Date.now()) {
    return "";
  }
  return entry.value;
}

async function isMemberInGuild(guild, userId) {
  if (!guild || !userId) return false;
  if (typeof guild.members?.fetch !== "function") return true;
  const member = await guild.members.fetch(userId).catch(() => null);
  return Boolean(member);
}

const TRANSCRIPTS_DIR = path.resolve(__dirname, "../../transcripts");
if (!fs.existsSync(TRANSCRIPTS_DIR)) {
  fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });
}

const TICKET_TYPES = {
  commission: {
    id: "commission",
    label: "Order Project",
    description: "Order sistem game, map building, model 3D, atau custom project",
    color: 0x3498db,
    prefix: "order",
  },
  bug: {
    id: "bug",
    label: "Bantuan Teknis",
    description: "Konsultasi error script, bug teknis, atau penyesuaian sistem",
    color: 0xe74c3c,
    prefix: "support",
  },
  partner: {
    id: "partner",
    label: "Partnership & Bisnis",
    description: "Kerjasama antar studio, sponsorship, creator, atau investor",
    color: 0xf1c40f,
    prefix: "partner",
  },
  general: {
    id: "general",
    label: "Bantuan Umum / Tanya-tanya",
    description: "Pertanyaan seputar server, role, atau konsultasi umum",
    color: 0x2ecc71,
    prefix: "help",
  },
};

function generateTicketCode() {
  return crypto.randomBytes(4).toString("hex").toLowerCase();
}

function buildTicketPanelEmbed() {
  return new EmbedBuilder()
    .setTitle("🎫 PUSAT LAYANAN & TICKETING SOREVI LABS")
    .setDescription(
      `Selamat datang di **Helpdesk Resmi Sorevi Labs**!\n\n` +
      `Silakan pilih kategori tiket yang sesuai dengan kebutuhan Anda melalui tombol di bawah. Sistem akan membuatkan saluran komunikasi privat langsung dengan tim developer Sorevi Labs.\n\n` +
      `**Kategori Layanan:**\n` +
      `• 🛠️ **Order Project:** Pembuatan sistem, map obstacle/race, model 3D, atau custom project.\n` +
      `• 🔧 **Bantuan Teknis:** Konsultasi error script, bug teknis, atau penyesuaian sistem.\n` +
      `• 🤝 **Partnership & Bisnis:** Penawaran kerjasama dan kolaborasi studio/creator.\n` +
      `• ❓ **Bantuan Umum:** Pertanyaan seputar server atau konsultasi umum.\n\n` +
      `_Harap persiapkan detail pertanyaan atau kebutuhan proyek Anda dengan jelas._`
    )
    .setColor(0x5865f2)
    .setFooter({
      text: "Sorevi Labs • Roblox Development & Service Hub",
    })
    .setTimestamp();
}

function buildTicketPanelComponents() {
  const rowButtons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("ticket_open_commission")
      .setLabel("Order Project")
      .setEmoji("🛠️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("ticket_open_bug")
      .setLabel("Bantuan Teknis")
      .setEmoji("🔧")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId("ticket_open_partner")
      .setLabel("Partnership")
      .setEmoji("🤝")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("ticket_open_general")
      .setLabel("Bantuan Umum")
      .setEmoji("❓")
      .setStyle(ButtonStyle.Success)
  );

  return [rowButtons];
}

function buildManualTicketButtons(targetUserId) {
  const rowButtons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`ticket_manual_open_commission_${targetUserId}`)
      .setLabel("Order Project")
      .setEmoji("🛠️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`ticket_manual_open_bug_${targetUserId}`)
      .setLabel("Bantuan Teknis")
      .setEmoji("🔧")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`ticket_manual_open_partner_${targetUserId}`)
      .setLabel("Partnership")
      .setEmoji("🤝")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`ticket_manual_open_general_${targetUserId}`)
      .setLabel("Bantuan Umum")
      .setEmoji("❓")
      .setStyle(ButtonStyle.Success)
  );

  return [rowButtons];
}

function buildTicketModal(typeKey) {
  const type = TICKET_TYPES[typeKey] || TICKET_TYPES.general;
  const modal = new ModalBuilder()
    .setCustomId(`modal_ticket_submit_${type.id}`)
    .setTitle(`Buat Tiket: ${type.label}`.slice(0, 45));

  const subjectInput = new TextInputBuilder()
    .setCustomId("input_subject")
    .setLabel("Judul / Topik Singkat")
    .setPlaceholder("Contoh: Order Map Summit Kit / Error race timer")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(true);

  const gameOrProjectInput = new TextInputBuilder()
    .setCustomId("input_project")
    .setLabel("Nama Game / Proyek Terkait (Opsional)")
    .setPlaceholder("Contoh: Project Speed / Custom Racing")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(false);

  const descriptionInput = new TextInputBuilder()
    .setCustomId("input_description")
    .setLabel("Detail Keterangan / Masalah")
    .setPlaceholder(
      type.id === "commission"
        ? "Contoh: Layanan yang dipesan, catatan request khusus, metode transfer..."
        : "Jelaskan detail kendala, kronologi langkah terjadinya error, atau pertanyaan..."
    )
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder().addComponents(subjectInput),
    new ActionRowBuilder().addComponents(gameOrProjectInput),
    new ActionRowBuilder().addComponents(descriptionInput)
  );

  return modal;
}

function buildManualTicketModal(typeKey, targetUserId) {
  const type = TICKET_TYPES[typeKey] || TICKET_TYPES.general;
  const modal = new ModalBuilder()
    .setCustomId(`modal_manual_ticket_submit_${type.id}_${targetUserId}`)
    .setTitle(`Buat Tiket: ${type.label}`.slice(0, 45));

  const subjectInput = new TextInputBuilder()
    .setCustomId("input_subject")
    .setLabel("Judul / Topik Singkat")
    .setPlaceholder("Contoh: Order Map Obstacle / Konsultasi Sistem")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(true);

  const gameOrProjectInput = new TextInputBuilder()
    .setCustomId("input_project")
    .setLabel("Nama Game / Proyek (Opsional)")
    .setPlaceholder("Contoh: Sorevi Speed / Map Project")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(false);

  const descriptionInput = new TextInputBuilder()
    .setCustomId("input_description")
    .setLabel("Detail Keterangan / Scope Tiket")
    .setPlaceholder("Catatan tiket pengerjaan yang dibuat oleh staff...")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000)
    .setRequired(true);

  modal.addComponents(
    new ActionRowBuilder().addComponents(subjectInput),
    new ActionRowBuilder().addComponents(gameOrProjectInput),
    new ActionRowBuilder().addComponents(descriptionInput)
  );

  return modal;
}

function buildCloseTicketModal() {
  const modal = new ModalBuilder()
    .setCustomId("modal_ticket_close_submit")
    .setTitle("Konfirmasi Penutupan Tiket");

  const reasonInput = new TextInputBuilder()
    .setCustomId("input_close_reason")
    .setLabel("Alasan Penutupan Tiket (Opsional)")
    .setPlaceholder("Contoh: Masalah terselesaikan / Project telah selesai")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(500)
    .setRequired(false);

  modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
  return modal;
}

function buildTicketControls() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("ticket_accept")
      .setLabel("Accept Project")
      .setEmoji("🚀")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("ticket_transcript")
      .setLabel("Export Transkrip")
      .setEmoji("📑")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("ticket_close")
      .setLabel("Tutup Tiket")
      .setEmoji("🔒")
      .setStyle(ButtonStyle.Danger)
  );
}

function buildAcceptTicketModal(defaultProjectName = "") {
  const modal = new ModalBuilder()
    .setCustomId("modal_ticket_accept_submit")
    .setTitle("Terima Proyek & Mulai Pengerjaan");

  const nameInput = new TextInputBuilder()
    .setCustomId("input_accept_name")
    .setLabel("Nama Project")
    .setPlaceholder("Contoh: Mount DRP / Speed Racing")
    .setValue(defaultProjectName.slice(0, 100) || "")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(true);

  const totalInput = new TextInputBuilder()
    .setCustomId("input_accept_total")
    .setLabel("Total Biaya Proyek")
    .setPlaceholder("Contoh: 500k / 500.000 / 1.5jt")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(50)
    .setRequired(true);

  const dpInput = new TextInputBuilder()
    .setCustomId("input_accept_dp")
    .setLabel("Nominal DP / Terbayar Saat Ini")
    .setPlaceholder("Contoh: 250k (Kosongkan jika langsung lunas)")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(50)
    .setRequired(false);

  const estimationInput = new TextInputBuilder()
    .setCustomId("input_accept_estimation")
    .setLabel("Estimasi Pengerjaan")
    .setPlaceholder("Contoh: 5-7 hari kerja")
    .setValue("5-7 hari kerja")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(100)
    .setRequired(false);

  const notesInput = new TextInputBuilder()
    .setCustomId("input_accept_notes")
    .setLabel("Scope & Catatan Detail Pengerjaan")
    .setPlaceholder("Contoh: 10 CP obstacle, Summit kit + Leaderboard, garansi 7 hari...")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000)
    .setRequired(false);

  modal.addComponents(
    new ActionRowBuilder().addComponents(nameInput),
    new ActionRowBuilder().addComponents(totalInput),
    new ActionRowBuilder().addComponents(dpInput),
    new ActionRowBuilder().addComponents(estimationInput),
    new ActionRowBuilder().addComponents(notesInput)
  );

  return modal;
}

async function findStaffRoles(guild) {
  await guild.roles.fetch().catch(() => {});
  const staffRoleKeywords = [
    "founder",
    "lead project developer",
    "project developer",
    "head of support",
    "builder",
    "3d modeler",
    "ui/ux",
    "qa",
  ];

  return guild.roles.cache.filter((role) =>
    staffRoleKeywords.some((keyword) => role.name.toLowerCase().includes(keyword))
  );
}

async function findTicketPingRole(guild) {
  await guild.roles.fetch().catch(() => {});
  if (config.ticketPingRoleId) {
    const byId = guild.roles.cache.get(config.ticketPingRoleId);
    if (byId) return byId;
  }
  return (
    guild.roles.cache.find((r) => r.name.toLowerCase().includes("ticket ping")) || null
  );
}

function memberHasRole(member, roleId) {
  if (!member || !roleId) return false;
  if (typeof member.roles?.cache?.has === "function") {
    return member.roles.cache.has(roleId);
  }
  if (Array.isArray(member.roles)) {
    return member.roles.includes(roleId);
  }
  return false;
}

function hasManageChannelsPermission(memberPermissions) {
  return Boolean(
    memberPermissions?.has?.(PermissionFlagsBits.Administrator) ||
      memberPermissions?.has?.(PermissionFlagsBits.ManageChannels)
  );
}

async function hasTicketPingRole(member, guild, explicitRoleId = config.ticketPingRoleId) {
  if (!member) return false;
  if (explicitRoleId) {
    return memberHasRole(member, explicitRoleId);
  }
  if (!guild) return false;
  const role = await findTicketPingRole(guild);
  return memberHasRole(member, role?.id);
}

async function canAccessTicketControls(interaction, explicitRoleId = config.ticketPingRoleId) {
  if (hasManageChannelsPermission(interaction?.memberPermissions || interaction?.member?.permissions)) {
    return true;
  }
  return hasTicketPingRole(interaction?.member, interaction?.guild, explicitRoleId);
}

function isStaffMember(member, staffRoles) {
  if (!member) return false;
  if (
    member.permissions?.has(PermissionFlagsBits.Administrator) ||
    member.permissions?.has(PermissionFlagsBits.ManageChannels)
  ) {
    return true;
  }
  if (!staffRoles) return false;
  return staffRoles.some((r) => member.roles?.cache?.has(r.id));
}

function extractTicketCreatorId(channel, guild) {
  const stored = ticketStore.getTicket(channel.id);
  if (stored?.creatorId) return stored.creatorId;

  if (channel.topic) {
    const match = channel.topic.match(/Pembuat:\s*.*?\((\d{16,20})\)/i);
    if (match) return match[1];
  }

  const botId = guild?.client?.user?.id;
  const userOverwrite = channel.permissionOverwrites?.cache?.find(
    (po) => po.type === 1 && po.id !== botId
  );
  return userOverwrite ? userOverwrite.id : null;
}

async function getOrCreateActiveTicketsCategory(guild) {
  await guild.channels.fetch().catch(() => {});
  let targetCategory = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildCategory && c.name.includes("ACTIVE TICKETS")
  );

  if (!targetCategory) {
    const staffRoles = await findStaffRoles(guild);
    const botMember = guild.members.me || (await guild.members.fetchMe());

    const catOverwrites = [
      {
        id: guild.roles.everyone?.id || guild.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: botMember.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageMessages,
        ],
      },
      ...staffRoles.map((r) => ({
        id: r.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
        ],
      })),
    ];

    targetCategory = await guild.channels.create({
      name: "🎫 ｜ ACTIVE TICKETS",
      type: ChannelType.GuildCategory,
      permissionOverwrites: catOverwrites,
      reason: "Auto-create Active Tickets category",
    });
  }

  if (targetCategory) {
    const childCount = guild.channels.cache.filter((c) => c.parentId === targetCategory.id).size;
    if (childCount < DISCORD_MAX_CHANNELS_PER_CATEGORY) {
      return targetCategory;
    }

    const baseName = targetCategory.name;
    for (let idx = 2; idx <= 15; idx++) {
      const overflowName = `${baseName} ${idx}`;
      let overflowCat = guild.channels.cache.find(
        (c) => c.type === ChannelType.GuildCategory && c.name === overflowName
      );
      if (overflowCat) {
        const overflowCount = guild.channels.cache.filter((c) => c.parentId === overflowCat.id).size;
        if (overflowCount < DISCORD_MAX_CHANNELS_PER_CATEGORY) {
          return overflowCat;
        }
        continue;
      }

      const staffRoles = await findStaffRoles(guild);
      const botMember = guild.members.me || (await guild.members.fetchMe());
      overflowCat = await guild.channels.create({
        name: overflowName,
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
          {
            id: guild.roles.everyone?.id || guild.id,
            deny: [PermissionFlagsBits.ViewChannel],
          },
          {
            id: botMember.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.ManageMessages,
              PermissionFlagsBits.MentionEveryone,
            ],
          },
          ...staffRoles.map((r) => ({
            id: r.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.ManageMessages,
            ],
          })),
        ],
        reason: "Auto-create Closed Tickets overflow category (50 channel limit)",
      });
      return overflowCat;
    }
  }

  return targetCategory;
}

async function getOrCreateClosedTicketsCategory(guild) {
  await guild.channels.fetch().catch(() => {});
  let targetCategory = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildCategory && c.name.includes("CLOSED TICKETS")
  );

  if (!targetCategory) {
    const staffRoles = await findStaffRoles(guild);
    const botMember = guild.members.me || (await guild.members.fetchMe());

    const catOverwrites = [
      {
        id: guild.roles.everyone?.id || guild.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: botMember.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageMessages,
        ],
      },
      ...staffRoles.map((r) => ({
        id: r.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      })),
    ];

    targetCategory = await guild.channels.create({
      name: "🔒 ｜ CLOSED TICKETS",
      type: ChannelType.GuildCategory,
      permissionOverwrites: catOverwrites,
      reason: "Auto-create Closed Tickets category",
    });
  }

  if (targetCategory) {
    const childCount = guild.channels.cache.filter((c) => c.parentId === targetCategory.id).size;
    if (childCount < DISCORD_MAX_CHANNELS_PER_CATEGORY) {
      return targetCategory;
    }

    const baseName = targetCategory.name;
    for (let idx = 2; idx <= 15; idx++) {
      const overflowName = `${baseName} ${idx}`;
      let overflowCat = guild.channels.cache.find(
        (c) => c.type === ChannelType.GuildCategory && c.name === overflowName
      );
      if (overflowCat) {
        const overflowCount = guild.channels.cache.filter((c) => c.parentId === overflowCat.id).size;
        if (overflowCount < DISCORD_MAX_CHANNELS_PER_CATEGORY) {
          return overflowCat;
        }
        continue;
      }

      const staffRoles = await findStaffRoles(guild);
      const botMember = guild.members.me || (await guild.members.fetchMe());
      overflowCat = await guild.channels.create({
        name: overflowName,
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
          {
            id: guild.roles.everyone?.id || guild.id,
            deny: [PermissionFlagsBits.ViewChannel],
          },
          {
            id: botMember.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.ManageMessages,
              PermissionFlagsBits.MentionEveryone,
            ],
          },
          ...staffRoles.map((r) => ({
            id: r.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.ManageMessages,
            ],
          })),
        ],
        reason: "Auto-create Closed Tickets overflow category (50 channel limit)",
      });
      return overflowCat;
    }
  }

  return targetCategory;
}

async function logToTicketLogs(guild, embed) {
  try {
    const logChannel = guild.channels.cache.find(
      (c) => c.isTextBased() && c.name.includes("ticket-logs")
    );
    if (logChannel) {
      await logChannel.send({ embeds: [embed] });
    }
  } catch (error) {
    console.error("Gagal mengirim log ke ticket-logs:", error.message);
  }
}

async function logToBotLogs(guild, { action, userId, channelId, details }) {
  try {
    const logChannel = guild.channels.cache.find(
      (c) => c.isTextBased() && c.name.includes("bot-logs")
    );
    if (logChannel) {
      const logEmbed = new EmbedBuilder()
        .setTitle("Log Aktivitas Bot")
        .addFields(
          { name: "Aksi", value: action || "Unknown", inline: true },
          { name: "User", value: userId ? `<@${userId}>` : "System", inline: true },
          { name: "Channel", value: channelId ? `<#${channelId}>` : "N/A", inline: true }
        )
        .setColor(0x5865f2)
        .setTimestamp();

      if (details) {
        logEmbed.addFields({ name: "Keterangan", value: details, inline: false });
      }

      await logChannel.send({ embeds: [logEmbed] });
    }
  } catch (error) {
    console.error("Gagal mengirim log ke bot-logs:", error.message);
  }
}

function isTicketChannel(channel) {
  if (!channel || !channel.isTextBased() || channel.isVoiceBased()) return false;
  const isInTicketCategory =
    channel.parent &&
    (channel.parent.name.includes("ACTIVE TICKETS") ||
      channel.parent.name.includes("ACTIVE WARRANTY") ||
      channel.parent.name.includes("CLOSED TICKETS") ||
      channel.parent.name.includes("HELPDESK"));
  const hasTicketPrefix = /^🎫・sl-|^sl-|^order-|^support-|^partner-|^help-|^closed-sl-|^🔒・sl-/i.test(
    channel.name
  );

  return isInTicketCategory || hasTicketPrefix;
}

function buildTicketWelcomeEmbed({
  user,
  type,
  ticketCode,
  buyerName = "",
  formData = {},
  userInGuild = true,
  createdByStaff = false,
}) {
  const codeUpper = String(ticketCode || "").toUpperCase();
  const description = createdByStaff
    ? `Halo <@${user.id}>, tiket ini telah dibuatkan oleh **tim kami** untuk komunikasi dan koordinasi kebutuhan Anda di **Sorevi Labs**.\n\n` +
      `Silakan periksa detail di bawah ini dan sampaikan konfirmasi atau informasi tambahan jika diperlukan.`
    : `Halo <@${user.id}>, terima kasih telah membuka tiket di **Sorevi Labs**.\n\n` +
      `Tim kami telah menerima permintaan Anda dan akan segera merespons. Silakan lengkapi detail tambahan jika diperlukan.`;

  const embed = new EmbedBuilder()
    .setTitle(`TIKET: ${type.label.toUpperCase()} [${codeUpper}]`)
    .setDescription(description)
    .addFields(
      {
        name: createdByStaff ? "Klien" : "Pembuat Tiket",
        value: `<@${user.id}> (\`${user.tag}\`)`,
        inline: true,
      },
      { name: "Kategori", value: `${type.label}`, inline: true },
      { name: "Kode Tiket", value: `\`${codeUpper}\``, inline: true }
    )
    .setColor(type.color)
    .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
    .setTimestamp();

  if (!userInGuild) {
    embed.addFields({
      name: "Status Akses User",
      value: "User belum join server. Akses channel ini akan diberikan otomatis begitu dia bergabung.",
      inline: false,
    });
  }

  if (buyerName) {
    embed.addFields({ name: "Buyer", value: `\`${buyerName}\``, inline: true });
  }
  if (formData.subject) {
    embed.addFields({ name: "Judul / Topik", value: formData.subject, inline: false });
  }
  if (formData.project) {
    embed.addFields({ name: "Nama Game / Proyek", value: formData.project, inline: true });
  }
  if (formData.description) {
    embed.addFields({ name: "Catatan / Keterangan", value: formData.description, inline: false });
  }

  return embed;
}

async function createTicketChannel(guild, user, typeKey, formData = {}) {
  const type = TICKET_TYPES[typeKey] || TICKET_TYPES.general;
  const ticketCode = generateTicketCode();
  const buyerName = String(formData.buyerName || formData.customName || "").trim();
  const createdByStaff = Boolean(formData.createdByStaff);
  const createdByUser = formData.createdByUser || null;
  const channelName = buildTicketChannelName(ticketCode);

  const staffRoles = await findStaffRoles(guild);
  const ticketPingRole = await findTicketPingRole(guild);
  const botMember = guild.members.me || (await guild.members.fetchMe());
  const activeCategory = await getOrCreateActiveTicketsCategory(guild);
  const userInGuild = await isMemberInGuild(guild, user.id);

  const permissionOverwrites = [
    {
      id: guild.roles.everyone?.id || guild.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
    ...(userInGuild
      ? [
          {
            id: user.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.ReadMessageHistory,
              PermissionFlagsBits.AttachFiles,
              PermissionFlagsBits.EmbedLinks,
            ],
          },
        ]
      : []),
    {
      id: botMember.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.MentionEveryone,
      ],
    },
    ...staffRoles.map((role) => ({
      id: role.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    })),
  ];

  if (ticketPingRole && !staffRoles.has(ticketPingRole.id)) {
    permissionOverwrites.push({
      id: ticketPingRole.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
    });
  }

  const channel = await guild.channels.create({
    name: channelName,
    type: ChannelType.GuildText,
    parent: activeCategory ? activeCategory.id : null,
    permissionOverwrites,
    topic: `Tiket ID: ${ticketCode.toUpperCase()} | Pembuat: ${user.tag} (${user.id})${buyerName ? ` | Buyer: ${buyerName}` : ""} | Kategori: ${type.label}${userInGuild ? "" : " | Status: Menunggu Join Server"}`,
    reason: `Tiket baru dibuka oleh ${user.tag}`,
  });

  ticketStore.upsertOpenTicket({
    channelId: channel.id,
    guildId: guild.id,
    creatorId: user.id,
    ticketCode: ticketCode.toUpperCase(),
    categoryKey: type.id,
    openCategoryId: activeCategory ? activeCategory.id : null,
    originalName: channelName,
    buyerName: buyerName || null,
    creatorPendingJoin: !userInGuild,
    createdByStaff,
  });

  const embed = buildTicketWelcomeEmbed({
    user,
    type,
    ticketCode,
    buyerName,
    formData,
    userInGuild,
    createdByStaff,
  });

  if (!ticketPingRole) {
    console.warn("[Ticket] Role 'Ticket Ping' belum ditemukan di server; jalankan npm run ticket:setup-role.");
  }

  const pingContent = `<@${user.id}> ${ticketPingRole ? `<@&${ticketPingRole.id}>` : ""}`;

  await channel.send({
    content: pingContent.trim(),
    embeds: [embed],
    allowedMentions: {
      users: userInGuild ? [user.id] : [],
      roles: ticketPingRole ? [ticketPingRole.id] : [],
    },
  });

  const logEmbed = new EmbedBuilder()
    .setTitle(createdByStaff ? "Tiket Baru Dibuka (Manual oleh Tim)" : "Tiket Baru Dibuka")
    .addFields(
      { name: "Kode Tiket", value: `\`${ticketCode.toUpperCase()}\``, inline: true },
      { name: "Channel", value: `<#${channel.id}>`, inline: true },
      { name: "Kategori", value: type.label, inline: true },
      {
        name: createdByStaff ? "Klien" : "Pembuat",
        value: `${user.tag} (<@${user.id}>)${userInGuild ? "" : " — belum join server"}`,
        inline: false,
      }
    )
    .setColor(type.color)
    .setTimestamp();

  if (createdByStaff && createdByUser) {
    logEmbed.addFields({
      name: "Dibuat Oleh",
      value: `${createdByUser.tag} (<@${createdByUser.id}>)`,
      inline: false,
    });
  }

  if (buyerName) {
    logEmbed.addFields({ name: "Buyer", value: `\`${buyerName}\``, inline: true });
  }

  await logToTicketLogs(guild, logEmbed);

  return channel;
}

async function exportTranscriptMarkdown(channel) {
  let allMessages = [];
  let lastId;

  while (true) {
    const options = { limit: 100 };
    if (lastId) options.before = lastId;

    const messages = await channel.messages.fetch(options);
    if (messages.size === 0) break;

    allMessages.push(...messages.values());
    lastId = messages.last().id;

    if (messages.size < 100) break;
  }

  allMessages.reverse();

  let mdText = `# Transkrip Tiket SOREVI LABS: #${channel.name}\n\n`;
  mdText += `* **Topik:** ${channel.topic || "Tidak ada"}\n`;
  mdText += `* **Waktu Export:** ${new Date().toISOString()}\n`;
  mdText += `* **Total Pesan:** ${allMessages.length}\n\n`;
  mdText += `---\n\n`;

  for (const msg of allMessages) {
    const time = msg.createdAt.toISOString();
    const author = `${msg.author.tag} (${msg.author.id})`;
    const content = msg.content || "(Embed / Attachment)";
    mdText += `### [${time}] ${author}\n${content}\n\n`;
  }

  const safeName = channel.name.replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = `transcript-${safeName}.md`;
  const filePath = path.join(TRANSCRIPTS_DIR, fileName);
  fs.writeFileSync(filePath, mdText, "utf-8");

  return { fileName, filePath, count: allMessages.length };
}

function buildGraceActionRow(disabled = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("ticket_reopen")
      .setLabel("Reopen")
      .setEmoji("🔓")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("ticket_archive_now")
      .setLabel("Archive Now")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(disabled)
  );
}

function buildGracePeriodEmbed({ creatorId, graceEndsAt, reason, closeSource, transcriptFileName }) {
  const unix = Math.floor(graceEndsAt / 1000);
  const headerLine =
    closeSource === "AUTO_IDLE_7D"
      ? "Tiket ini ditutup otomatis karena tidak ada aktivitas selama **7 hari**."
      : "Tiket ini telah ditutup oleh **tim kami**.";

  const embed = new EmbedBuilder()
    .setTitle("🔒 Tiket Telah Ditutup")
    .setDescription(
      `Terima kasih telah menghubungi **Sorevi Labs**. ${headerLine}\n\n` +
        `Anda masih dapat membaca riwayat percakapan ini hingga **<t:${unix}:F>** (**<t:${unix}:R>**).\n\n` +
        `Jika masih ada pertanyaan atau ingin melanjutkan diskusi, silakan hubungi tim kami sebelum waktu tersebut berakhir.`
    )
    .addFields(
      { name: "Alasan Penutupan", value: reason || "Tidak ada alasan yang diberikan", inline: false }
    )
    .setColor(0xf59e0b)
    .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
    .setTimestamp();

  if (transcriptFileName) {
    embed.addFields({
      name: "File Transkrip Lokal",
      value: `\`transcripts/${transcriptFileName}\``,
      inline: false,
    });
  }

  return embed;
}

function buildArchivedEmbed({ creatorId, archivedById, transcriptFileName }) {
  const actorNote = archivedById
    ? `Diarsipkan lebih cepat oleh <@${archivedById}>.`
    : "Masa tunggu Read-Only 24 jam telah berakhir.";
  const memberNote = creatorId
    ? `Akses baca <@${creatorId}> telah dicabut.`
    : "Akses baca pembuat tiket telah dicabut.";

  const embed = new EmbedBuilder()
    .setTitle("📦 Tiket Diarsipkan (Akses Ditutup)")
    .setDescription(
      `${actorNote}\n${memberNote}\n` +
        `Channel ini tetap tersimpan rapi di kategori **Closed Tickets** untuk referensi tim.`
    )
    .setColor(0x64748b)
    .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
    .setTimestamp();

  if (transcriptFileName) {
    embed.addFields({
      name: "Transkrip Terbaru",
      value: `\`transcripts/${transcriptFileName}\``,
      inline: false,
    });
  }
  return embed;
}

function buildReopenedEmbed({ creatorId, reopenedById }) {
  return new EmbedBuilder()
    .setTitle("🔓 Tiket Dibuka Kembali")
    .setDescription(
      `Tiket dibuka kembali oleh <@${reopenedById}>.\n` +
        `${creatorId ? `<@${creatorId}> kini dapat mengirim pesan kembali.` : "Pembuat tiket dapat mengirim pesan kembali."} ` +
        `Timer idle 7 hari telah di-reset.`
    )
    .setColor(0x2ecc71)
    .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
    .setTimestamp();
}

const STATUS_META = {
  OPEN: { label: "🟢 Aktif (OPEN)", color: 0x2ecc71 },
  CLOSED_GRACE: { label: "🔒 Read-Only (24 Jam)", color: 0xf59e0b },
  ARCHIVED: { label: "📦 Diarsipkan (ARCHIVED)", color: 0x64748b },
  CONVERTED: { label: "🚀 Dialihkan ke Project / Garansi", color: 0x5865f2 },
};

function buildTicketStatusEmbed(ticket, idleCloseMs = config.ticketIdleCloseMs) {
  const meta = STATUS_META[ticket.status] || { label: ticket.status, color: 0x3498db };
  const lastActivityUnix = Math.floor((ticket.lastActivityAt || ticket.createdAt || Date.now()) / 1000);

  const embed = new EmbedBuilder()
    .setTitle(`🎫 STATUS TIKET [${ticket.ticketCode || "-"}]`)
    .setColor(meta.color)
    .addFields(
      { name: "🔑 Kode Tiket", value: `\`${ticket.ticketCode || "-"}\``, inline: true },
      { name: "📊 Status", value: meta.label, inline: true },
      {
        name: "👤 Pembuat Tiket",
        value: ticket.creatorId ? `<@${ticket.creatorId}>` : "Tidak diketahui",
        inline: true,
      },
      {
        name: "💬 Aktivitas Terakhir",
        value: `<t:${lastActivityUnix}:R> (<t:${lastActivityUnix}:f>)`,
        inline: false,
      }
    )
    .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
    .setTimestamp();

  const buyerLabel = ticket.buyerName || ticket.customName || null;
  if (buyerLabel) {
    embed.addFields({ name: "Buyer", value: `\`${buyerLabel}\``, inline: true });
  }

  if (Array.isArray(ticket.extraUserIds) && ticket.extraUserIds.length > 0) {
    const pendingSet = new Set(Array.isArray(ticket.pendingUserIds) ? ticket.pendingUserIds : []);
    embed.addFields({
      name: "Akses Tambahan",
      value: ticket.extraUserIds
        .map((id) => `<@${id}>${pendingSet.has(id) ? " *(pending join)*" : ""}`)
        .join(", "),
      inline: false,
    });
  }

  if (ticket.status === "OPEN") {
    const idleUnix = Math.floor(((ticket.lastActivityAt || Date.now()) + idleCloseMs) / 1000);
    embed.addFields({
      name: "⏳ Auto-Close (7 Hari Idle)",
      value: `<t:${idleUnix}:R> (<t:${idleUnix}:F>)`,
      inline: false,
    });
  } else if (ticket.status === "CLOSED_GRACE" && ticket.graceEndsAt) {
    const graceUnix = Math.floor(ticket.graceEndsAt / 1000);
    embed.addFields({
      name: "⏳ Masa Baca Berakhir (Read-Only)",
      value: `<t:${graceUnix}:R> (<t:${graceUnix}:F>)`,
      inline: false,
    });
    if (ticket.closeReason) {
      embed.addFields({ name: "📝 Alasan Penutupan", value: ticket.closeReason, inline: false });
    }
  } else if (ticket.status === "ARCHIVED" && ticket.archivedAt) {
    const archivedUnix = Math.floor(ticket.archivedAt / 1000);
    embed.addFields({
      name: "📦 Diarsipkan Pada",
      value: `<t:${archivedUnix}:F> (<t:${archivedUnix}:R>)`,
      inline: false,
    });
  }

  return embed;
}

async function enterGracePeriodClose({
  channel,
  guild,
  reason = "Tidak ada alasan yang diberikan",
  actorUser = null,
  closeSource = "MANUAL",
}) {
  if (inFlightChannels.has(channel.id)) {
    return { ok: false, message: "Tiket sedang diproses, mohon tunggu sebentar." };
  }
  inFlightChannels.add(channel.id);

  try {
    const existing = ticketStore.getTicket(channel.id);
    if (existing && (existing.status === "CLOSED_GRACE" || existing.status === "ARCHIVED")) {
      return { ok: false, message: "Tiket ini sudah berada dalam status tertutup atau arsip." };
    }

    const now = Date.now();
    const graceEndsAt = now + config.ticketGracePeriodMs;
    const creatorId = extractTicketCreatorId(channel, guild);
    const openCategoryId = existing?.openCategoryId || channel.parentId || null;
    const originalName = existing?.originalName || channel.name;

    const closedCategory = await getOrCreateClosedTicketsCategory(guild);
    const staffRoles = await findStaffRoles(guild);
    const botMember = guild.members.me || (await guild.members.fetchMe());

    const graceOverwrites = [
      {
        id: guild.roles.everyone?.id || guild.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: botMember.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.MentionEveryone,
        ],
      },
      ...staffRoles.map((r) => ({
        id: r.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
        ],
      })),
    ];

    const memberIdsToReadOnly = Array.from(
      new Set([creatorId, ...(Array.isArray(existing?.extraUserIds) ? existing.extraUserIds : [])].filter(Boolean))
    );
    for (const memberId of memberIdsToReadOnly) {
      if (await isMemberInGuild(guild, memberId)) {
        graceOverwrites.push({
          id: memberId,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
          deny: [
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.AddReactions,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.SendMessagesInThreads,
            PermissionFlagsBits.CreatePublicThreads,
            PermissionFlagsBits.CreatePrivateThreads,
          ],
        });
      }
    }

    if (closedCategory && channel.parentId !== closedCategory.id) {
      await channel.setParent(closedCategory.id, { lockPermissions: false });
    }
    await channel.permissionOverwrites.set(
      graceOverwrites,
      `Tiket ditutup (Read-Only 24 jam): ${reason}`
    );

    const cleanName = channel.name.replace(/^[^\w-]+・?/, "");
    const closedName = `🔒・${cleanName}`;

    const closeEmbed = buildGracePeriodEmbed({
      creatorId,
      graceEndsAt,
      reason,
      closedById: actorUser?.id || null,
      closeSource,
    });

    const graceMessage = await channel.send({
      content: creatorId ? `<@${creatorId}>` : undefined,
      embeds: [closeEmbed],
      allowedMentions: {
        users: creatorId ? [creatorId] : [],
        roles: [],
      },
    });

    ticketStore.markClosedGrace({
      channelId: channel.id,
      creatorId,
      openCategoryId,
      closedCategoryId: closedCategory ? closedCategory.id : null,
      originalName,
      graceEndsAt,
      graceMessageId: graceMessage.id,
      closeReason: reason,
      closeSource,
      now,
    });

    // Rename non-blocking agar rate-limit Discord (2x per 10 menit per channel)
    // tidak menahan pengiriman embed penutupan atau penyimpanan state tiket.
    if (channel.name !== closedName) {
      channel.setName(closedName, "Rename channel ke Closed Tickets (Read-Only)").catch((err) => {
        console.warn(`[Ticket] Skip/delay rename channel ${channel.id}: ${err.message}`);
      });
    }

    const logEmbed = new EmbedBuilder()
      .setTitle(closeSource === "AUTO_IDLE_7D" ? "Tiket Auto-Close (7 Hari Idle)" : "Tiket Ditutup (Read-Only 24 Jam)")
      .addFields(
        { name: "Nama Channel", value: `<#${channel.id}> (\`#${channel.name}\`)`, inline: true },
        {
          name: "Ditutup Oleh",
          value: actorUser ? `${actorUser.tag} (<@${actorUser.id}>)` : "System (Idle 7 Hari)",
          inline: true,
        },
        { name: "Alasan", value: reason, inline: false },
        {
          name: "Akhir Masa Baca",
          value: `<t:${Math.floor(graceEndsAt / 1000)}:F> (<t:${Math.floor(graceEndsAt / 1000)}:R>)`,
          inline: false,
        }
      )
      .setColor(0xf59e0b)
      .setTimestamp();

    await logToTicketLogs(guild, logEmbed);

    await logToBotLogs(guild, {
      action: closeSource === "AUTO_IDLE_7D" ? "Auto-Close Tiket (Idle 7d)" : "Tutup Tiket (Grace 24h)",
      userId: actorUser ? actorUser.id : guild.client.user.id,
      channelId: channel.id,
      details: `Alasan: ${reason}`,
    });

    try {
      const warrantyService = require("./warrantyService");
      warrantyService.handleManualTicketClose(channel.id);
    } catch {}

    return { ok: true, message: "Tiket ditutup dan masuk masa Read-Only 24 jam." };
  } finally {
    inFlightChannels.delete(channel.id);
  }
}

async function closeTicket(interaction, reason = "Tidak ada alasan yang diberikan") {
  if (!isTicketChannel(interaction.channel)) {
    return interaction.reply({
      content: "Command ini hanya bisa digunakan di dalam channel tiket aktif.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const channel = interaction.channel;
  const guild = interaction.guild;

  await interaction.reply({
    content: "Tiket sedang ditutup ke mode Read-Only 24 jam di kategori Closed Tickets...",
    flags: MessageFlags.Ephemeral,
  });

  try {
    const result = await enterGracePeriodClose({
      channel,
      guild,
      reason,
      actorUser: interaction.user,
      closeSource: "MANUAL",
    });

    if (!result.ok) {
      await interaction.editReply({ content: result.message });
      return;
    }

    await interaction.editReply({
      content: "Tiket berhasil ditutup. Pembuat tiket masih bisa membaca chat selama **24 jam** sebelum akses dicabut.",
    });
  } catch (err) {
    console.error("Gagal menutup tiket:", err);
    await interaction.editReply({
      content: `Terjadi error saat menutup tiket: ${err.message}`,
    }).catch(() => {});
  }
}

async function reopenTicket(interaction) {
  const channel = interaction.channel;
  const guild = interaction.guild;
  const stored = ticketStore.getTicket(channel.id);

  if (!stored || stored.status !== "CLOSED_GRACE") {
    return interaction.reply({
      content: "Tiket ini tidak sedang berada dalam masa Read-Only 24 jam.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const staffRoles = await findStaffRoles(guild);
  const hasPingRole = await hasTicketPingRole(interaction.member, guild);
  const creatorId = stored.creatorId || extractTicketCreatorId(channel, guild);
  const canReopen =
    isStaffMember(interaction.member, staffRoles) ||
    hasPingRole ||
    interaction.user.id === creatorId;

  if (!canReopen) {
    return interaction.reply({
      content: "Hanya pembuat tiket atau staff yang dapat membuka kembali tiket ini.",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (inFlightChannels.has(channel.id)) {
    return interaction.reply({
      content: "Tiket sedang diproses, coba sebentar lagi.",
      flags: MessageFlags.Ephemeral,
    });
  }
  inFlightChannels.add(channel.id);

  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const activeCategory = stored.openCategoryId
      ? await guild.channels.fetch(stored.openCategoryId).catch(() => null)
      : await getOrCreateActiveTicketsCategory(guild);

    if (activeCategory && channel.parentId !== activeCategory.id) {
      await channel.setParent(activeCategory.id, { lockPermissions: false });
    }

    const memberIdsToRestore = Array.from(
      new Set([creatorId, ...(Array.isArray(stored.extraUserIds) ? stored.extraUserIds : [])].filter(Boolean))
    );
    for (const memberId of memberIdsToRestore) {
      const inGuild = await isMemberInGuild(guild, memberId);
      if (inGuild) {
        await channel.permissionOverwrites.edit(memberId, {
          ViewChannel: true,
          ReadMessageHistory: true,
          SendMessages: true,
          AddReactions: true,
          AttachFiles: true,
          EmbedLinks: true,
          SendMessagesInThreads: true,
        });
      } else {
        ticketStore.setUserPendingJoin(channel.id, memberId, true);
      }
    }

    if (stored.graceMessageId) {
      try {
        const msg = await channel.messages.fetch(stored.graceMessageId);
        if (msg.components && msg.components.length > 0) {
          await msg.edit({ components: [buildGraceActionRow(true)] });
        }
      } catch {}
    }

    ticketStore.markReopened(channel.id);

    await channel.send({
      content: creatorId ? `<@${creatorId}>` : undefined,
      embeds: [buildReopenedEmbed({ creatorId, reopenedById: interaction.user.id })],
      allowedMentions: { users: creatorId ? [creatorId] : [], roles: [] },
    });

    // Rename non-blocking agar rate-limit Discord (2x per 10 menit per channel) tidak menahan reopen.
    const cleanName = channel.name.replace(/^[^\w-]+・?/, "");
    const targetName = stored.originalName || `🎫・${cleanName}`;
    if (channel.name !== targetName) {
      channel.setName(targetName, "Reopen ticket channel").catch((err) => {
        console.warn(`[Ticket] Skip/delay rename reopen ${channel.id}: ${err.message}`);
      });
    }

    await logToBotLogs(guild, {
      action: "Reopen Tiket",
      userId: interaction.user.id,
      channelId: channel.id,
      details: "Tiket dibuka kembali dari masa Read-Only 24 jam",
    });

    await interaction.editReply({ content: "Tiket berhasil dibuka kembali." });
  } catch (err) {
    console.error("Gagal reopen tiket:", err);
    await interaction.editReply({ content: `Gagal membuka kembali tiket: ${err.message}` }).catch(() => {});
  } finally {
    inFlightChannels.delete(channel.id);
  }
}

async function finalizeArchiveChannel({ channel, guild, archivedById = null }) {
  if (inFlightChannels.has(channel.id)) {
    return { ok: false, message: "Tiket sedang diproses, mohon tunggu sebentar." };
  }
  inFlightChannels.add(channel.id);

  try {
    const stored = ticketStore.getTicket(channel.id);
    if (stored && stored.status === "ARCHIVED") {
      return { ok: false, message: "Tiket ini sudah diarsipkan." };
    }

    const creatorId = stored?.creatorId || extractTicketCreatorId(channel, guild);
    const transcriptFileName = null;

    const closedCategory = await getOrCreateClosedTicketsCategory(guild);
    const staffRoles = await findStaffRoles(guild);
    const botMember = guild.members.me || (await guild.members.fetchMe());

    const archivedOverwrites = [
      {
        id: guild.roles.everyone?.id || guild.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: botMember.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      ...staffRoles.map((r) => ({
        id: r.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      })),
    ];

    const memberIdsToDeny = Array.from(
      new Set([creatorId, ...(Array.isArray(stored?.extraUserIds) ? stored.extraUserIds : [])].filter(Boolean))
    );
    for (const memberId of memberIdsToDeny) {
      if (await isMemberInGuild(guild, memberId)) {
        archivedOverwrites.push({
          id: memberId,
          deny: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
          ],
        });
      }
    }

    if (closedCategory && channel.parentId !== closedCategory.id) {
      await channel.setParent(closedCategory.id, { lockPermissions: false });
    }
    await channel.permissionOverwrites.set(
      archivedOverwrites,
      archivedById ? `Tiket diarsipkan oleh ${archivedById}` : "Masa Read-Only 24 jam berakhir"
    );

    if (stored?.graceMessageId) {
      try {
        const msg = await channel.messages.fetch(stored.graceMessageId);
        await msg.edit({ components: [buildGraceActionRow(true)] });
      } catch {}
    }

    ticketStore.markArchived(channel.id);

    await channel.send({
      embeds: [
        buildArchivedEmbed({
          creatorId,
          archivedById,
          transcriptFileName,
        }),
      ],
    });

    await logToBotLogs(guild, {
      action: archivedById ? "Archive Tiket (Manual)" : "Archive Tiket (Auto 24h)",
      userId: archivedById || guild.client.user.id,
      channelId: channel.id,
      details: "Akses user dicabut; channel tetap tersimpan di Closed Tickets",
    });

    return { ok: true, message: "Tiket diarsipkan dan akses member telah dicabut (channel tetap tersimpan)." };
  } finally {
    inFlightChannels.delete(channel.id);
  }
}

async function archiveTicketNow(interaction) {
  const guild = interaction.guild;
  const staffRoles = await findStaffRoles(guild);
  const hasPingRole = await hasTicketPingRole(interaction.member, guild);
  if (!isStaffMember(interaction.member, staffRoles) && !hasPingRole) {
    return interaction.reply({
      content: "Hanya tim/staff yang dapat mengarsipkan tiket lebih cepat.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await finalizeArchiveChannel({
      channel: interaction.channel,
      guild,
      archivedById: interaction.user.id,
    });
    await interaction.editReply({ content: result.message });
  } catch (err) {
    console.error("Gagal archive ticket:", err);
    await interaction.editReply({ content: `Gagal mengarsipkan tiket: ${err.message}` }).catch(() => {});
  }
}

async function recordTicketActivity(message) {
  if (!message || message.author?.bot || !message.guildId) return false;
  const channel = message.channel;
  if (!channel || channel.type !== ChannelType.GuildText) return false;

  const existing = ticketStore.getTicket(channel.id);
  if (existing) {
    if (existing.status !== "OPEN") return false;
    return ticketStore.touchActivity(channel.id, message.createdTimestamp);
  }

  const parentName = channel.parent?.name || "";
  if (parentName.includes("ACTIVE TICKETS")) {
    const creatorId = extractTicketCreatorId(channel, message.guild);
    ticketStore.upsertOpenTicket({
      channelId: channel.id,
      guildId: message.guildId,
      creatorId,
      openCategoryId: channel.parentId,
      originalName: channel.name,
      now: message.createdTimestamp,
    });
    return true;
  }

  return false;
}

async function checkTicketTimers(client) {
  const now = Date.now();

  const expiredOpen = ticketStore.findExpiredOpenTickets(config.ticketIdleCloseMs, now);
  for (const record of expiredOpen) {
    try {
      const channel = await client.channels.fetch(record.channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || !channel.guild) {
        ticketStore.markArchived(record.channelId, now);
        continue;
      }

      await enterGracePeriodClose({
        channel,
        guild: channel.guild,
        reason: "Tidak ada aktivitas selama 7 hari (Auto-Close)",
        actorUser: null,
        closeSource: "AUTO_IDLE_7D",
      });
    } catch (err) {
      console.error(`[TicketTimer] Gagal auto-close tiket ${record.channelId}:`, err.message);
    }
  }

  const expiredGrace = ticketStore.findExpiredGraceTickets(now);
  for (const record of expiredGrace) {
    try {
      const channel = await client.channels.fetch(record.channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || !channel.guild) {
        ticketStore.markArchived(record.channelId, now);
        continue;
      }

      await finalizeArchiveChannel({
        channel,
        guild: channel.guild,
        archivedById: null,
      });
    } catch (err) {
      console.error(`[TicketTimer] Gagal archive tiket ${record.channelId}:`, err.message);
    }
  }
}

async function acceptTicketAsProject(interaction, { projectName, estimation, totalPrice, dpPaid, picUserId, notes }) {
  const channel = interaction.channel;
  const guild = interaction.guild;

  if (!isTicketChannel(channel)) {
    return interaction.reply({
      content: "Aksi ini hanya bisa dijalankan di dalam channel tiket aktif.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const { calculatePaymentDetails } = require("../utils/currencyUtils");
  const paymentInfo = calculatePaymentDetails(totalPrice, dpPaid);
  const projectService = require("./projectService");

  // Deteksi pembuat tiket dari channel topic
  let clientUser = null;
  if (channel.topic) {
    const match = channel.topic.match(/Pembuat:\s*.*?\((\d{16,20})\)/i);
    if (match) {
      clientUser = await guild.client.users.fetch(match[1]).catch(() => null);
    }
  }

  // Jika tidak ditemukan dari topic, cari dari permission overwrites non-bot
  if (!clientUser) {
    const nonStaffOverwrite = channel.permissionOverwrites.cache.find(
      (po) => po.type === 1 && po.id !== guild.client.user.id
    );
    if (nonStaffOverwrite) {
      clientUser = await guild.client.users.fetch(nonStaffOverwrite.id).catch(() => null);
    }
  }

  // Tentukan PIC
  let picUser = interaction.user;
  if (picUserId) {
    const cleanId = picUserId.replace(/[<@!>]/g, "").trim();
    if (cleanId) {
      const fetchedPic = await guild.client.users.fetch(cleanId).catch(() => null);
      if (fetchedPic) picUser = fetchedPic;
    }
  }

  // Dapatkan Kategori ACTIVE PROJECTS
  const activeProjectsCategory = await projectService.getOrCreateActiveProjectsCategory(guild);

  // 1. Pindahkan dan rename channel yang sama ke 🚀・prj-<slug>
  const slug = projectName
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^\w\-]+/g, "")
    .slice(0, 30) || "custom-project";
  const newChannelName = `🚀・prj-${slug}`;

  const storedTicket = ticketStore.getTicket(channel.id);
  const buyerLabel = storedTicket?.buyerName || storedTicket?.customName || null;
  const channelTopic = `Project: ${projectName} | Client: ${clientUser ? `${clientUser.tag} (${clientUser.id})` : "N/A"}${buyerLabel ? ` | Buyer: ${buyerLabel}` : ""} | PIC: ${picUser ? `${picUser.tag} (${picUser.id})` : "N/A"} | Estimasi: ${estimation || "5-7 hari kerja"} | Biaya: ${paymentInfo.totalFormatted}`;

  await channel.edit({
    name: newChannelName,
    parent: activeProjectsCategory ? activeProjectsCategory.id : null,
    topic: channelTopic.slice(0, 1024),
    reason: `Tiket di-accept menjadi project aktif oleh ${interaction.user.tag}`,
  });

  ticketStore.markConverted(channel.id);

  // 2. Beri role Verified Client ke klien
  if (clientUser) {
    await projectService.assignVerifiedClientRole(guild, clientUser.id);
  }

  // 3. Kirim embed pengerjaan di dalam channel (tanpa bocoran /controls)
  const projectAcceptEmbed = new EmbedBuilder()
    .setTitle(`PROJECT WORKSPACE: ${projectName.toUpperCase()}`)
    .setDescription(
      `Pesanan proyek **${projectName}** telah resmi masuk ke slot pengerjaan Sorevi Labs.\n` +
      `Channel ini telah dialihkan ke kategori **ACTIVE PROJECTS**. Klien dan tim developer dapat berkolaborasi di sini.\n\n` +
      `📌 **Status Pengerjaan:** Dalam Pengerjaan (In Progress)\n` +
      (buyerLabel ? `**Buyer:** \`${buyerLabel}\`\n` : "") +
      `⏱️ **Estimasi Pengerjaan:** \`${estimation || "5-7 hari kerja"}\`\n` +
      `💻 **PIC:** <@${picUser.id}> (\`${picUser.tag}\`)\n` +
      `💰 **Total Biaya:** \`${paymentInfo.totalFormatted}\`\n` +
      `💵 **DP / Terbayar:** \`${paymentInfo.dpFormatted}\`\n` +
      `📊 **Sisa Tagihan:** \`${paymentInfo.sisaFormatted}\`\n` +
      `💳 **Status Tagihan:** ${paymentInfo.statusText}\n` +
      `📝 **Catatan / Scope:** ${notes || "Sesuai diskusi tiket"}\n\n` +
      `_Tim developer kami akan terus membagikan pembaruan progres di saluran ini._`
    )
    .setColor(paymentInfo.isLunas ? 0x2ecc71 : 0x3498db)
    .setFooter({ text: "Sorevi Labs • Active Project Workspace" })
    .setTimestamp();

  await channel.send({
    content: clientUser ? `<@${clientUser.id}>` : undefined,
    embeds: [projectAcceptEmbed],
  });

  // 4. Log ke ticket-logs & bot-logs
  const logEmbed = new EmbedBuilder()
    .setTitle("Project Dimulai")
    .addFields(
      { name: "Nama Project", value: projectName, inline: true },
      { name: "Channel", value: `<#${channel.id}> (\`#${newChannelName}\`)`, inline: true },
      { name: "Client", value: clientUser ? `<@${clientUser.id}>` : "N/A", inline: true },
      { name: "PIC", value: `<@${picUser.id}>`, inline: true },
      { name: "Total Biaya", value: paymentInfo.totalFormatted, inline: true },
      { name: "DP", value: paymentInfo.dpFormatted, inline: true }
    )
    .setColor(0x3498db)
    .setTimestamp();

  await logToTicketLogs(guild, logEmbed);

  await logToBotLogs(guild, {
    action: "Accept Project",
    userId: interaction.user.id,
    channelId: channel.id,
    details: `Project "${projectName}" dipindahkan ke Active Projects`,
  });

  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({
      content: `Proyek **${projectName}** berhasil diterima. Channel telah dipindahkan ke kategori **ACTIVE PROJECTS** (#${newChannelName}).`,
    });
  } else {
    await interaction.reply({
      content: `Proyek **${projectName}** berhasil diterima. Channel telah dipindahkan ke kategori **ACTIVE PROJECTS** (#${newChannelName}).`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handoverTicket(interaction, { projectName, notes, durationDays }) {
  const channel = interaction.channel;
  const guild = interaction.guild;

  if (!isTicketChannel(channel)) {
    return interaction.reply({
      content: "Aksi ini hanya bisa dijalankan di dalam channel tiket aktif.",
      flags: MessageFlags.Ephemeral,
    });
  }

  let clientUser = null;
  if (channel.topic) {
    const match = channel.topic.match(/Pembuat:\s*.*?\((\d{16,20})\)/i);
    if (match) {
      clientUser = await guild.client.users.fetch(match[1]).catch(() => null);
    }
  }
  if (!clientUser) {
    const nonStaffOverwrite = channel.permissionOverwrites.cache.find(
      (po) => po.type === 1 && po.id !== guild.client.user.id
    );
    if (nonStaffOverwrite) {
      clientUser = await guild.client.users.fetch(nonStaffOverwrite.id).catch(() => null);
    }
  }

  const warrantyService = require("./warrantyService");
  const pName = projectName || (channel.topic?.match(/Topik:\s*([^|]+)/i)?.[1]?.trim()) || channel.name.replace(/^sl-/, "Project ");

  await warrantyService.startWarranty(guild, {
    ticketChannel: channel,
    clientUser,
    picUser: interaction.user,
    projectName: pName,
    notes: notes || "Ownership place / project telah diserahterimakan kepada klien.",
    durationDays: durationDays || 7,
    actorUser: interaction.user,
  });

  ticketStore.markConverted(channel.id);

  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({
      content: `Masa garansi & full support resmi diaktifkan selama ${durationDays || 7} hari untuk **${pName}**.`,
    });
  } else {
    await interaction.reply({
      content: `Masa garansi & full support resmi diaktifkan selama ${durationDays || 7} hari untuk **${pName}**.`,
      flags: MessageFlags.Ephemeral,
    });
  }
}

function buildActiveTicketControlsEmbed(channel) {
  return new EmbedBuilder()
    .setTitle("🎫 KONTROL TIKET OPERASIONAL (ADMIN/STAFF)")
    .setDescription(
      `Panel manajemen operasional untuk channel tiket <#${channel.id}> (\`#${channel.name}\`).\n\n` +
      `• **🚀 Accept Project:** Terima pesanan & pindahkan channel ke Active Projects.\n` +
      `• **📑 Export Transkrip:** Simpan riwayat percakapan ke file Markdown.\n` +
      `• **🔒 Tutup Tiket:** Tutup tiket & pindahkan ke Closed Tickets jika non-proyek.`
    )
    .setColor(0x3498db)
    .setFooter({ text: "Sorevi Labs • Ticket Controls (Ephemeral)" });
}

function buildClosedTicketControls(isGrace = false) {
  const buttons = [];

  if (isGrace) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId("ticket_reopen")
        .setLabel("Reopen")
        .setEmoji("🔓")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId("ticket_archive_now")
        .setLabel("Archive Now")
        .setEmoji("📦")
        .setStyle(ButtonStyle.Secondary)
    );
  }

  buttons.push(
    new ButtonBuilder()
      .setCustomId("ticket_transcript")
      .setLabel("Download Transkrip")
      .setEmoji("📑")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("closed_ticket_delete")
      .setLabel("Hapus Channel Permanen")
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger)
  );

  return new ActionRowBuilder().addComponents(...buttons);
}

function buildClosedTicketControlsEmbed(channel, ticket = null) {
  const isGrace = ticket?.status === "CLOSED_GRACE";
  const graceLine =
    isGrace && ticket.graceEndsAt
      ? `\n\n⏳ **Sisa masa baca klien:** <t:${Math.floor(ticket.graceEndsAt / 1000)}:R> (<t:${Math.floor(ticket.graceEndsAt / 1000)}:F>)\n` +
        `• **🔓 Reopen:** Buka kembali tiket & kembalikan akses kirim pesan klien.\n` +
        `• **📦 Archive Now:** Akhiri masa tunggu sekarang & cabut akses baca klien.`
      : "";

  return new EmbedBuilder()
    .setTitle("🔒 KONTROL ARSIP TIKET (CLOSED)")
    .setDescription(
      `Channel ini merupakan tiket yang telah ditutup (<#${channel.id}>).${graceLine}\n\n` +
      `Gunakan tombol di bawah untuk mengelola tiket, mengunduh transkrip, atau menghapus channel secara permanen.`
    )
    .setColor(isGrace ? 0xf59e0b : 0x7f8c8d)
    .setFooter({ text: "Sorevi Labs • Closed Ticket Controls (Ephemeral)" });
}

async function deleteClosedTicket(interaction) {
  const channel = interaction.channel;
  const isClosed =
    channel.name.startsWith("closed-") ||
    (channel.parent && channel.parent.name.includes("CLOSED TICKETS"));

  if (!isClosed) {
    return interaction.reply({
      content: "Hanya channel tiket yang sudah ditutup/diarsipkan yang dapat dihapus.",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.reply({
    content: "Channel tiket ini akan dihapus secara permanen dalam 5 detik...",
  });

  setTimeout(async () => {
    try {
      await channel.delete("Dihapus permanen oleh staff");
    } catch (err) {
      console.error("Gagal menghapus closed ticket:", err.message);
    }
  }, 5000);
}

function buildMemberAddedEmbed({ targetUserId, isReadOnlyChannel = false }) {
  const description = isReadOnlyChannel
    ? `<@${targetUserId}> telah ditambahkan ke channel ini dengan akses baca **(read-only)**.`
    : `<@${targetUserId}> telah ditambahkan ke channel ini oleh **tim kami**.`;

  return new EmbedBuilder()
    .setTitle("Akses Channel Ditambahkan")
    .setDescription(description)
    .setColor(0x2ecc71)
    .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
    .setTimestamp();
}

async function addTicketMemberAccess(guild, channel, targetUser, actorUser, store = ticketStore) {
  const userInGuild = await isMemberInGuild(guild, targetUser.id);
  const parentName = channel.parent?.name || "";
  const existing = store.getTicket(channel.id);
  const inferredStatus =
    parentName.includes("CLOSED TICKETS")
      ? "CLOSED_GRACE"
      : parentName.includes("ACTIVE PROJECTS") || parentName.includes("ACTIVE WARRANTY") || parentName.includes("COMPLETED PROJECTS")
        ? "CONVERTED"
        : "OPEN";

  const isReadOnlyChannel =
    existing?.status === "CLOSED_GRACE" ||
    parentName.includes("CLOSED TICKETS") ||
    parentName.includes("COMPLETED PROJECTS");

  if (userInGuild) {
    if (isReadOnlyChannel) {
      await channel.permissionOverwrites.edit(
        targetUser.id,
        {
          ViewChannel: true,
          ReadMessageHistory: true,
          SendMessages: false,
          AddReactions: false,
          AttachFiles: false,
          SendMessagesInThreads: false,
          CreatePublicThreads: false,
          CreatePrivateThreads: false,
        },
        `Akses read-only ditambahkan oleh ${actorUser?.tag || actorUser?.id || "staff"}`
      );
    } else {
      await channel.permissionOverwrites.edit(
        targetUser.id,
        {
          ViewChannel: true,
          SendMessages: true,
          ReadMessageHistory: true,
          AttachFiles: true,
          EmbedLinks: true,
        },
        `Akses tiket ditambahkan oleh ${actorUser?.tag || actorUser?.id || "staff"}`
      );
    }
  }

  store.addExtraUser(channel.id, targetUser.id, {
    pendingJoin: !userInGuild,
    fallbackMeta: {
      guildId: guild.id,
      creatorId: extractTicketCreatorId(channel, guild),
      originalName: channel.name,
      status: inferredStatus,
    },
  });

  if (actorUser) {
    await logToBotLogs(guild, {
      action: "Tambah Akses Tiket",
      userId: actorUser.id,
      channelId: channel.id,
      details: `Menambahkan <@${targetUser.id}> (${targetUser.tag})${userInGuild ? "" : " — pending join"}`,
    });
  }

  return { userInGuild, isReadOnlyChannel };
}

async function removeTicketMemberAccess(guild, channel, targetUser, actorUser, store = ticketStore) {
  const botId = guild.client?.user?.id || guild.members?.me?.id;
  if (targetUser.id === botId) {
    return { ok: false, message: "Tidak bisa mencabut akses bot dari channel ini." };
  }

  const userInGuild = await isMemberInGuild(guild, targetUser.id);
  const existingOverwrite = channel.permissionOverwrites?.cache?.get?.(targetUser.id);

  if (existingOverwrite) {
    await channel.permissionOverwrites.delete(
      targetUser.id,
      `Akses tiket dicabut oleh ${actorUser?.tag || actorUser?.id || "staff"}`
    );
  } else if (userInGuild && typeof channel.permissionOverwrites?.edit === "function") {
    await channel.permissionOverwrites
      .delete(targetUser.id, `Akses tiket dicabut oleh ${actorUser?.tag || actorUser?.id || "staff"}`)
      .catch(() => {});
  }

  store.removeExtraUser(channel.id, targetUser.id);

  if (actorUser) {
    await logToBotLogs(guild, {
      action: "Cabut Akses Tiket",
      userId: actorUser.id,
      channelId: channel.id,
      details: `Mencabut akses <@${targetUser.id}> (${targetUser.tag})`,
    });
  }

  return { ok: true, userInGuild };
}

async function grantPendingTicketsAccess(member, store = ticketStore) {
  if (!member?.guild || !member?.id) return [];

  const records =
    typeof store.findTicketsByUser === "function"
      ? store.findTicketsByUser(member.id, member.guild.id)
      : store.findTicketsByCreator(member.id, member.guild.id);
  if (records.length === 0) return [];

  const granted = [];
  for (const record of records) {
    try {
      const channel = await member.guild.channels.fetch(record.channelId).catch(() => null);
      if (!channel || !channel.isTextBased() || channel.isVoiceBased()) continue;

      const parentName = channel.parent?.name || "";

      if (record.status === "OPEN") {
        await channel.permissionOverwrites.edit(
          member.id,
          {
            ViewChannel: true,
            SendMessages: true,
            ReadMessageHistory: true,
            AttachFiles: true,
            EmbedLinks: true,
          },
          "Auto-grant akses tiket saat member bergabung ke server"
        );
      } else if (record.status === "CLOSED_GRACE") {
        await channel.permissionOverwrites.edit(
          member.id,
          {
            ViewChannel: true,
            ReadMessageHistory: true,
            SendMessages: false,
            AddReactions: false,
            AttachFiles: false,
            SendMessagesInThreads: false,
            CreatePublicThreads: false,
            CreatePrivateThreads: false,
          },
          "Auto-grant akses read-only tiket saat member bergabung ke server"
        );
      } else if (record.status === "CONVERTED") {
        const isActiveConverted =
          parentName.includes("ACTIVE PROJECTS") ||
          parentName.includes("ACTIVE WARRANTY");
        if (!isActiveConverted) continue;

        await channel.permissionOverwrites.edit(
          member.id,
          {
            ViewChannel: true,
            SendMessages: true,
            ReadMessageHistory: true,
            AttachFiles: true,
            EmbedLinks: true,
          },
          "Auto-grant akses project/garansi saat klien/member bergabung ke server"
        );
      } else {
        continue;
      }

      const isPendingCreator = record.creatorId === member.id && record.creatorPendingJoin;
      const isPendingExtra =
        Array.isArray(record.pendingUserIds) && record.pendingUserIds.includes(member.id);

      if (isPendingCreator || isPendingExtra) {
        if (typeof store.setUserPendingJoin === "function") {
          store.setUserPendingJoin(record.channelId, member.id, false);
        } else {
          store.setCreatorPendingJoin(record.channelId, false);
        }
        const accessText =
          record.status === "CLOSED_GRACE"
            ? "akses baca (read-only) ke channel ini telah diberikan otomatis."
            : "akses ke channel ini telah diberikan otomatis.";
        await channel
          .send({
            content: `Halo <@${member.id}>, Anda baru saja bergabung ke server — ${accessText}`,
            allowedMentions: { users: [member.id], roles: [] },
          })
          .catch(() => {});
      }

      granted.push({ channelId: record.channelId, status: record.status });
    } catch (err) {
      console.error(`[Ticket] Gagal auto-grant akses ${record.channelId} untuk ${member.id}:`, err.message);
    }
  }

  return granted;
}

module.exports = {
  TICKET_TYPES,
  buildTicketChannelName,
  normalizeDiscordUserId,
  setPendingManualBuyerName,
  consumePendingManualBuyerName,
  isMemberInGuild,
  addTicketMemberAccess,
  removeTicketMemberAccess,
  grantPendingTicketsAccess,
  buildTicketPanelEmbed,
  buildTicketPanelComponents,
  buildManualTicketButtons,
  buildTicketModal,
  buildManualTicketModal,
  buildCloseTicketModal,
  buildTicketControls,
  buildActiveTicketControlsEmbed,
  buildClosedTicketControls,
  buildClosedTicketControlsEmbed,
  buildAcceptTicketModal,
  acceptTicketAsProject,
  handoverTicket,
  createTicketChannel,
  exportTranscriptMarkdown,
  closeTicket,
  reopenTicket,
  archiveTicketNow,
  enterGracePeriodClose,
  finalizeArchiveChannel,
  recordTicketActivity,
  checkTicketTimers,
  findTicketPingRole,
  hasManageChannelsPermission,
  hasTicketPingRole,
  canAccessTicketControls,
  buildGracePeriodEmbed,
  buildGraceActionRow,
  buildTicketStatusEmbed,
  buildTicketWelcomeEmbed,
  buildMemberAddedEmbed,
  deleteClosedTicket,
  isTicketChannel,
  logToBotLogs,
  logToTicketLogs,
};
