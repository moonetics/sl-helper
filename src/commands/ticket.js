const {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} = require("discord.js");
const { config } = require("../config");
const projectService = require("../services/projectService");
const ticketService = require("../services/ticketService");
const ticketStore = require("../services/ticketStore");

function canManageChannelAccess(channel) {
  if (!channel) return false;
  const parentName = channel.parent?.name || "";
  return (
    ticketService.isTicketChannel(channel) ||
    projectService.isProjectChannel(channel) ||
    parentName.includes("ACTIVE WARRANTY") ||
    parentName.includes("CLOSED TICKETS") ||
    parentName.includes("COMPLETED PROJECTS")
  );
}

async function resolveTargetUser(interaction) {
  const userOption = interaction.options.getUser("user");
  const userIdOption = interaction.options.getString("user_id");

  if (!userOption && !userIdOption) {
    return { error: "Harap isi salah satu: `user` atau `user_id`." };
  }

  if (userOption && userIdOption) {
    return { error: "Pilih salah satu saja: `user` **atau** `user_id` (jangan keduanya sekaligus)." };
  }

  if (userOption) {
    return { user: userOption };
  }

  const normalizedId = ticketService.normalizeDiscordUserId(userIdOption);
  if (!normalizedId) {
    return { error: "Format `user_id` tidak valid. Masukkan User ID Discord berupa angka 17–20 digit." };
  }

  const fetched = await interaction.client.users.fetch(normalizedId).catch(() => null);
  if (!fetched) {
    return { error: `User dengan ID \`${normalizedId}\` tidak ditemukan di Discord.` };
  }

  return { user: fetched };
}

function canBackupChannel(channel, ticket) {
  if (!channel) return false;
  if (ticket && (ticket.status === "CLOSED_GRACE" || ticket.status === "ARCHIVED")) {
    return true;
  }
  const parentName = channel.parent?.name || "";
  if (parentName.includes("CLOSED TICKETS") || parentName.includes("COMPLETED PROJECTS")) {
    return true;
  }
  if (/^(🔒・|closed-|📁・)/i.test(channel.name || "")) {
    return true;
  }
  return false;
}

const data = new SlashCommandBuilder()
  .setName("ticket")
  .setDescription("Sistem pembuatan dan panel tiket Sorevi Labs")
  .addSubcommand((sub) =>
    sub
      .setName("panel")
      .setDescription("Pasang panel pembuatan tiket interaktif di channel saat ini")
  )
  .addSubcommand((sub) =>
    sub
      .setName("create")
      .setDescription("Buka tiket manual untuk seorang member atau User ID (khusus staff)")
      .addUserOption((opt) =>
        opt
          .setName("user")
          .setDescription("Target member yang sudah ada di server")
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("user_id")
          .setDescription("Target User ID Discord (bisa untuk yang belum join server)")
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("buyer_name")
          .setDescription("Nama buyer/klien untuk label tiket (tidak mengubah nama channel)")
          .setMaxLength(80)
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("add")
      .setDescription("Tambahkan member atau User ID yang boleh mengakses tiket/project ini")
      .addUserOption((opt) =>
        opt
          .setName("user")
          .setDescription("Member yang sudah ada di server")
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("user_id")
          .setDescription("User ID Discord (bisa untuk yang belum join server)")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Cabut akses member atau User ID dari tiket/project ini")
      .addUserOption((opt) =>
        opt
          .setName("user")
          .setDescription("Member yang sudah ada di server")
          .setRequired(false)
      )
      .addStringOption((opt) =>
        opt
          .setName("user_id")
          .setDescription("User ID Discord yang ingin dicabut aksesnya")
          .setRequired(false)
      )
  )
  .addSubcommand((sub) =>
    sub
      .setName("status")
      .setDescription("Cek status dan timer countdown tiket di channel ini")
  )
  .addSubcommand((sub) =>
    sub
      .setName("backup")
      .setDescription("Backup transkrip .md untuk tiket yang sudah ditutup atau project selesai")
  );

async function execute(interaction) {
  if (!interaction.inGuild()) {
    return interaction.reply({
      content: "Command ini hanya bisa digunakan di dalam server.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const sub = interaction.options.getSubcommand();

  // 1. SUBCOMMAND: PANEL
  if (sub === "panel") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk memasang panel tiket.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = ticketService.buildTicketPanelEmbed();
    const components = ticketService.buildTicketPanelComponents();

    await interaction.channel.send({
      embeds: [embed],
      components,
    });

    return interaction.reply({
      content: "Panel tiket berhasil dipasang di channel ini.",
      flags: MessageFlags.Ephemeral,
    });
  }

  // 2. SUBCOMMAND: CREATE (Manual oleh Staff)
  if (sub === "create") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk membuat tiket manual.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const buyerName = (interaction.options.getString("buyer_name") || "").trim();
    const resolved = await resolveTargetUser(interaction);
    if (resolved.error) {
      return interaction.reply({
        content: resolved.error,
        flags: MessageFlags.Ephemeral,
      });
    }

    const targetUser = resolved.user;
    ticketService.setPendingManualBuyerName(interaction.user.id, targetUser.id, buyerName);

    const userInGuild = await ticketService.isMemberInGuild(interaction.guild, targetUser.id);
    const buyerLine = buyerName ? `\nBuyer: \`${buyerName}\`` : "";
    const statusLine = userInGuild
      ? ""
      : "\n⚠️ User ini **belum join server**. Tiket tetap bisa dibuat dan akses akan diberikan otomatis saat dia join.";

    const components = ticketService.buildManualTicketButtons(targetUser.id);

    return interaction.reply({
      content: `Pilih kategori tiket yang ingin dibuatkan untuk <@${targetUser.id}> (\`${targetUser.tag}\`):${buyerLine}${statusLine}`,
      components,
      flags: MessageFlags.Ephemeral,
    });
  }

  // 2b. SUBCOMMAND: ADD (Tambah user yang boleh mengakses channel tiket/project ini)
  if (sub === "add") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk menambahkan akses tiket.",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!canManageChannelAccess(interaction.channel)) {
      return interaction.reply({
        content: "Command `/ticket add` hanya bisa digunakan di dalam channel tiket, project, atau garansi.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const resolved = await resolveTargetUser(interaction);
    if (resolved.error) {
      return interaction.reply({
        content: resolved.error,
        flags: MessageFlags.Ephemeral,
      });
    }

    const targetUser = resolved.user;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const result = await ticketService.addTicketMemberAccess(
        interaction.guild,
        interaction.channel,
        targetUser,
        interaction.user
      );

      if (result.userInGuild) {
        const addedEmbed = ticketService.buildMemberAddedEmbed({
          targetUserId: targetUser.id,
          isReadOnlyChannel: result.isReadOnlyChannel,
        });
        await interaction.channel
          .send({
            content: `<@${targetUser.id}>`,
            embeds: [addedEmbed],
            allowedMentions: { users: [targetUser.id], roles: [] },
          })
          .catch(() => {});

        return interaction.editReply({
          content: `Akses untuk <@${targetUser.id}> (\`${targetUser.tag}\`) berhasil ditambahkan ke <#${interaction.channel.id}>${result.isReadOnlyChannel ? " (read-only)" : ""}.`,
        });
      }

      return interaction.editReply({
        content: `<@${targetUser.id}> (\`${targetUser.tag}\`) **belum join server**. User ID sudah dicatat dan akses ke <#${interaction.channel.id}> akan diberikan otomatis saat dia bergabung.`,
      });
    } catch (err) {
      console.error("Gagal menambahkan akses tiket:", err);
      return interaction.editReply({
        content: `Gagal menambahkan akses: ${err.message}`,
      });
    }
  }

  // 2c. SUBCOMMAND: REMOVE (Cabut akses user dari channel tiket/project ini)
  if (sub === "remove") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk mencabut akses tiket.",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!canManageChannelAccess(interaction.channel)) {
      return interaction.reply({
        content: "Command `/ticket remove` hanya bisa digunakan di dalam channel tiket, project, atau garansi.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const resolved = await resolveTargetUser(interaction);
    if (resolved.error) {
      return interaction.reply({
        content: resolved.error,
        flags: MessageFlags.Ephemeral,
      });
    }

    const targetUser = resolved.user;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const result = await ticketService.removeTicketMemberAccess(
        interaction.guild,
        interaction.channel,
        targetUser,
        interaction.user
      );

      if (!result.ok) {
        return interaction.editReply({ content: result.message });
      }

      return interaction.editReply({
        content: `Akses <@${targetUser.id}> (\`${targetUser.tag}\`) telah dicabut dari <#${interaction.channel.id}>.`,
      });
    } catch (err) {
      console.error("Gagal mencabut akses tiket:", err);
      return interaction.editReply({
        content: `Gagal mencabut akses: ${err.message}`,
      });
    }
  }

  // 3. SUBCOMMAND: STATUS (Cek timer idle 7d / grace 24h)
  if (sub === "status") {
    const ticket = ticketStore.getTicket(interaction.channelId);
    if (!ticket) {
      return interaction.reply({
        content: "Tidak ditemukan data timer tiket untuk channel ini.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const embed = ticketService.buildTicketStatusEmbed(ticket, config.ticketIdleCloseMs);
    return interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral,
    });
  }

  // 4. SUBCOMMAND: BACKUP (Manual transkrip .md hanya untuk tiket/project non-open)
  if (sub === "backup") {
    if (!(await ticketService.canAccessTicketControls(interaction))) {
      return interaction.reply({
        content: "Anda membutuhkan permission `Manage Channels` atau role `Ticket Ping` untuk melakukan backup transkrip.",
        flags: MessageFlags.Ephemeral,
      });
    }

    const ticket = ticketStore.getTicket(interaction.channelId);
    if (!canBackupChannel(interaction.channel, ticket)) {
      return interaction.reply({
        content:
          "Backup transkrip hanya bisa dijalankan di channel yang **sudah ditutup atau selesai** (`CLOSED TICKETS` / `COMPLETED PROJECTS`), bukan pada tiket yang masih `OPEN`.",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const transcriptInfo = await ticketService.exportTranscriptMarkdown(interaction.channel);
      const embed = new EmbedBuilder()
        .setTitle("📑 BACKUP TRANSKRIP BERHASIL")
        .setColor(0x2ecc71)
        .addFields(
          { name: "Channel", value: `<#${interaction.channel.id}>`, inline: true },
          { name: "Total Pesan", value: `${transcriptInfo.count} pesan`, inline: true },
          { name: "File Tersimpan", value: `\`transcripts/${transcriptInfo.fileName}\``, inline: false }
        )
        .setFooter({ text: "Sorevi Labs • Helpdesk & Ticketing" })
        .setTimestamp();

      return interaction.editReply({ embeds: [embed] });
    } catch (err) {
      console.error("Gagal backup transkrip:", err);
      return interaction.editReply({
        content: `Gagal melakukan backup transkrip: ${err.message}`,
      });
    }
  }
}

module.exports = {
  data,
  execute,
  canBackupChannel,
};
