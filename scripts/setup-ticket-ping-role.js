require("dotenv").config();
const { ChannelType, Client, GatewayIntentBits, PermissionFlagsBits } = require("discord.js");

const DEFAULT_ROLE_NAME = "Ticket Ping";

function buildTicketPingRoleOptions(roleName = DEFAULT_ROLE_NAME) {
  return {
    name: roleName,
    mentionable: false, // Allow anyone to @mention this role = OFF
    hoist: false, // Display separately = OFF
    permissions: 0n, // Tidak ada permission global; akses hanya diatur di kategori tiket
    reason: "Setup role khusus notifikasi tiket (Ticket Ping)",
  };
}

async function main() {
  if (!process.env.DISCORD_TOKEN || !process.env.GUILD_ID) {
    console.error("❌ DISCORD_TOKEN dan GUILD_ID wajib diisi di file .env terlebih dahulu.");
    process.exit(1);
  }

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  await client.login(process.env.DISCORD_TOKEN);

  try {
    const guild = await client.guilds.fetch(process.env.GUILD_ID);
    await guild.roles.fetch();
    await guild.channels.fetch();

    const roleName = process.env.TICKET_PING_ROLE_NAME?.trim() || DEFAULT_ROLE_NAME;
    let role = guild.roles.cache.find((r) => r.name.toLowerCase() === roleName.toLowerCase());

    if (role) {
      await role.edit({
        mentionable: false,
        hoist: false,
        reason: "Pastikan Allow anyone to @mention = OFF untuk Ticket Ping",
      });
      console.log(`✅ Role "${role.name}" sudah ada dan diperbarui (ID: ${role.id}, mentionable: OFF).`);
    } else {
      role = await guild.roles.create(buildTicketPingRoleOptions(roleName));
      console.log(`✅ Role "${role.name}" berhasil dibuat (ID: ${role.id}, mentionable: OFF).`);
    }

    const botMember = guild.members.me || (await guild.members.fetchMe());
    const ticketCategories = guild.channels.cache.filter(
      (c) =>
        c.type === ChannelType.GuildCategory &&
        (c.name.includes("ACTIVE TICKETS") || c.name.includes("CLOSED TICKETS"))
    );

    for (const category of ticketCategories.values()) {
      await category.permissionOverwrites.edit(botMember.id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        ManageChannels: true,
        ManageMessages: true,
        EmbedLinks: true,
        MentionEveryone: true,
      });

      if (category.name.includes("ACTIVE TICKETS")) {
        await category.permissionOverwrites.edit(role.id, {
          ViewChannel: true,
          ReadMessageHistory: true,
        });
      }

      console.log(`✅ Permission kategori "${category.name}" diperbarui.`);
    }

    console.log(`\nSelesai! Role ID: ${role.id}`);
    console.log(`(Opsional) Tambahkan ke .env: TICKET_PING_ROLE_ID=${role.id}`);
  } finally {
    client.destroy();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Gagal menjalankan setup-ticket-ping-role:", err);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_ROLE_NAME,
  buildTicketPingRoleOptions,
};
