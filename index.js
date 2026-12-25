const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  ChannelType,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonStyle
} = require('discord.js');
const express = require('express');
const fs = require('fs');
const path = require('path');

// ===== إعداداتك الأساسية =====
const DEFAULT_STAFF_ROLE_ID = '1555497789754974218';
const FALLBACK_BANNER_URL =
  'https://cdn.discordapp.com/attachments/1555576062623350914/1585987745581629492/Picsart_26-12-25_14-30-59-347.png?ex=6b2fa9b0&is=6b2e5830&hm=25bbf60810d1ff03740bd217c7578b6d00d9cf18ecd9239b47816cf3ea5d7457&';

const COMPONENTS_V2_FLAG = 1 << 15; // 32768
const EPHEMERAL_FLAG = 1 << 6; // 64
const DATA_PATH = path.join(__dirname, 'data.json');

// ===== تخزين البيانات (تحذيرات + حالة الاختصارات + إعدادات التكت) =====
function ensureDataFile() {
  if (!fs.existsSync(DATA_PATH)) {
    fs.writeFileSync(DATA_PATH, JSON.stringify({ guilds: {} }, null, 2), 'utf8');
  }
}

function loadData() {
  ensureDataFile();
  try {
    const raw = fs.readFileSync(DATA_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed.guilds || typeof parsed.guilds !== 'object') parsed.guilds = {};
    return parsed;
  } catch {
    return { guilds: {} };
  }
}

function saveData(data) {
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function getGuildData(guildId) {
  const db = loadData();
  if (!db.guilds[guildId]) {
    db.guilds[guildId] = {
      abbreviationsEnabled: true,
      warns: {}, // { [userId]: [ { reason, moderatorId, date } ] }
      ticketConfigs: {} // { [configId]: { type, image, text, items: [ { label, desc, roleId, emojiRaw } ] } }
    };
    saveData(db);
  }
  return { db, guild: db.guilds[guildId] };
}

// ===== أدوات مساعدة =====
function parseDurationToMs(input) {
  if (!input) return null;
  const match = String(input).trim().match(/^(\d+)\s*(s|m|h|d|w)$/i);
  if (!match) return null;
  const val = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000
  };
  const ms = val * multipliers[unit];
  if (ms <= 0 || ms > 28 * 24 * 60 * 60 * 1000) return null;
  return ms;
}

function parseEmoji(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Custom animated/static emoji: <a:name:123> or <:name:123>
  const customMatch = trimmed.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (customMatch) {
    return {
      animated: customMatch[1] === 'a',
      name: customMatch[2],
      id: customMatch[3]
    };
  }

  // name:id
  const colonMatch = trimmed.match(/^([a-zA-Z0-9_]+):(\d+)$/);
  if (colonMatch) {
    return {
      animated: false,
      name: colonMatch[1],
      id: colonMatch[2]
    };
  }

  // Unicode emoji
  return { name: trimmed };
}

function parseTicketOptionsInput(rawText) {
  const lines = String(rawText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const items = [];
  for (const line of lines) {
    const parts = line.split('|').map((p) => p.trim());
    const label = (parts[0] || 'قسم').slice(0, 80);
    const desc = (parts[1] || 'فتح تذكرة').slice(0, 100);
    const roleId = /^\d{15,22}$/.test(parts[2] || '') ? parts[2] : DEFAULT_STAFF_ROLE_ID;
    const emojiRaw = parts[3] || '';
    items.push({ label, desc, roleId, emojiRaw });
  }
  return items;
}

function extractUserId(token) {
  if (!token) return null;
  const mentionMatch = token.match(/^<@!?(\d+)>$/);
  if (mentionMatch) return mentionMatch[1];
  if (/^\d{15,22}$/.test(token.trim())) return token.trim();
  return null;
}

function isStaffMember(member, extraRoleIds = []) {
  if (!member) return false;
  if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;
  const roleIds = new Set([DEFAULT_STAFF_ROLE_ID, ...extraRoleIds.filter(Boolean)]);
  for (const id of roleIds) {
    if (member.roles?.cache?.has(id)) return true;
  }
  return false;
}

function parseTopic(topic = '') {
  const owner = topic.match(/owner:(\d+)/)?.[1] || null;
  const claimed = topic.match(/claimed:(\d+|none)/)?.[1] || 'none';
  const staffRole = topic.match(/staff:(\d+)/)?.[1] || DEFAULT_STAFF_ROLE_ID;
  const isTicket = topic.includes('ticket=1');
  return {
    isTicket,
    ownerId: owner,
    claimedById: claimed === 'none' ? null : claimed,
    staffRoleId: staffRole
  };
}

// ===== بناء Components V2 =====
function buildPanelComponents(configId, config) {
  const bannerUrl = config.image || FALLBACK_BANNER_URL;
  const textContent = config.text || 'قم باختيار قسم التذكرة المناسب لك';

  const containerComponents = [
    {
      type: 12, // MediaGallery
      items: [{ media: { url: bannerUrl } }]
    },
    {
      type: 10, // TextDisplay
      content: textContent
    },
    { type: 14, divider: true, spacing: 1 }
  ];

  if (config.type === 'buttons') {
    const btnItems = config.items.slice(0, 2);
    const buttons = btnItems.map((item, idx) => {
      const btn = {
        type: 2,
        style: idx === 0 ? ButtonStyle.Primary : ButtonStyle.Secondary,
        label: item.label,
        custom_id: `ticket_open_btn:${configId}:${idx}`
      };
      const emoji = parseEmoji(item.emojiRaw);
      if (emoji) btn.emoji = emoji;
      return btn;
    });

    containerComponents.push({
      type: 1, // ActionRow
      components: buttons
    });
  } else {
    const options = config.items.slice(0, 25).map((item, idx) => {
      const opt = {
        label: item.label,
        description: item.desc,
        value: `${configId}:${idx}`
      };
      const emoji = parseEmoji(item.emojiRaw);
      if (emoji) opt.emoji = emoji;
      return opt;
    });

    containerComponents.push({
      type: 1, // ActionRow
      components: [
        {
          type: 3, // StringSelect
          custom_id: `ticket_open_menu:${configId}`,
          placeholder: 'اختر نوع التذكرة',
          options
        }
      ]
    });
  }

  return [{ type: 17, components: containerComponents }];
}

function buildTicketComponents(ownerId, staffRoleId, bannerUrl, claimedById = null) {
  const isClaimed = Boolean(claimedById);

  const claimBtn = isClaimed
    ? {
        type: 2,
        style: ButtonStyle.Secondary,
        label: 'التكت مستلمة!',
        custom_id: 'ticket_claim',
        disabled: true
      }
    : {
        type: 2,
        style: ButtonStyle.Success,
        label: 'استلام',
        custom_id: 'ticket_claim',
        disabled: false
      };

  const closeBtn = {
    type: 2,
    style: ButtonStyle.Danger,
    label: 'إغلاق',
    custom_id: 'ticket_close_ask'
  };

  const footerText = isClaimed
    ? `الإدارة: <@&${staffRoleId}> | العضو: <@${ownerId}> | المستلم: <@${claimedById}>`
    : `الإدارة: <@&${staffRoleId}> | العضو: <@${ownerId}>`;

  return [
    {
      type: 17,
      components: [
        {
          type: 12,
          items: [{ media: { url: bannerUrl || FALLBACK_BANNER_URL } }]
        },
        {
          type: 10,
          content: '# مرحباً بك في التذكرة'
        },
        { type: 14, divider: true, spacing: 1 },
        {
          type: 1,
          components: [claimBtn, closeBtn]
        },
        { type: 14, divider: true, spacing: 1 },
        {
          type: 10,
          content: footerText
        }
      ]
    }
  ];
}

function buildCloseConfirmComponents() {
  return [
    {
      type: 17,
      components: [
        {
          type: 10,
          content: '⚠️ هل أنت متأكد من إغلاق وحذف هذه التذكرة نهائياً؟'
        },
        {
          type: 1,
          components: [
            {
              type: 2,
              style: ButtonStyle.Danger,
              label: 'تأكيد الحذف',
              custom_id: 'ticket_close_confirm'
            },
            {
              type: 2,
              style: ButtonStyle.Secondary,
              label: 'إلغاء',
              custom_id: 'ticket_close_cancel'
            }
          ]
        }
      ]
    }
  ];
}

// ===== سيرفر ويب بسيط للاستضافة =====
const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Bot is running!'));
app.listen(PORT, () => console.log(`Web server on ${PORT}`));

// ===== العميل =====
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

// تخزين مؤقت لبيانات /ticket قبل فتح المودال
const pendingTicketSetups = new Map();

// ===== تسجيل أوامر السلاش =====
async function registerCommands() {
  const commands = [
    new SlashCommandBuilder()
      .setName('ticket')
      .setDescription('إرسال بانل التذاكر')
      .addChannelOption((o) =>
        o
          .setName('channel')
          .setDescription('الروم الذي سيتم إرسال البانل فيه')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true)
      )
      .addStringOption((o) =>
        o.setName('image').setDescription('رابط صورة البانل').setRequired(true)
      )
      .addStringOption((o) =>
        o.setName('text').setDescription('النص تحت الصورة').setRequired(true)
      )
      .addStringOption((o) =>
        o
          .setName('type')
          .setDescription('نوع العرض')
          .addChoices(
            { name: 'buttons', value: 'buttons' },
            { name: 'menu', value: 'menu' }
          )
          .setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
      .setName('timeout')
      .setDescription('إعطاء تايم أوت لعضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addStringOption((o) =>
        o.setName('time').setDescription('المدة (مثال: 10m, 1h, 1d)').setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
      .setName('untimeout')
      .setDescription('إزالة التايم أوت عن عضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
      .setName('warn')
      .setDescription('إعطاء تحذير لعضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('السبب').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
      .setName('warns')
      .setDescription('عرض عدد تحذيرات عضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
      .setName('warnclear')
      .setDescription('حذف عدد من تحذيرات عضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addIntegerOption((o) =>
        o.setName('number').setDescription('عدد التحذيرات').setMinValue(1).setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

    new SlashCommandBuilder()
      .setName('clear')
      .setDescription('مسح عدد من الرسائل')
      .addIntegerOption((o) =>
        o
          .setName('number')
          .setDescription('عدد الرسائل (1 - 100)')
          .setMinValue(1)
          .setMaxValue(100)
          .setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),

    new SlashCommandBuilder()
      .setName('ban')
      .setDescription('حظر عضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addStringOption((o) => o.setName('time').setDescription('المدة (اختياري)').setRequired(false))
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

    new SlashCommandBuilder()
      .setName('unban')
      .setDescription('فك الحظر عن عضو')
      .addStringOption((o) => o.setName('user').setDescription('ID العضو').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),

    new SlashCommandBuilder()
      .setName('kick')
      .setDescription('طرد عضو')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers),

    new SlashCommandBuilder()
      .setName('lock')
      .setDescription('قفل الروم')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
      .setName('unlock')
      .setDescription('فتح الروم')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

    new SlashCommandBuilder()
      .setName('nick')
      .setDescription('تغيير اسم عضو المستعار')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addStringOption((o) => o.setName('name').setDescription('الاسم الجديد').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames),

    new SlashCommandBuilder()
      .setName('abbreviation')
      .setDescription('تفعيل أو تعطيل الاختصارات')
      .addStringOption((o) =>
        o
          .setName('stats')
          .setDescription('نعم أو لا')
          .addChoices({ name: 'نعم', value: 'yes' }, { name: 'لا', value: 'no' })
          .setRequired(true)
      )
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  ];

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(client.user.id), {
    body: commands.map((c) => c.toJSON())
  });
  console.log('Registered all slash commands.');
}

// ===== منطق فتح التذكرة =====
async function createTicketChannel(guild, user, config, item) {
  const staffRoleId = item.roleId || DEFAULT_STAFF_ROLE_ID;
  const safeName = `ticket-${user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user'}`;
  const bannerUrl = config.image || FALLBACK_BANNER_URL;

  const ticketChannel = await guild.channels.create({
    name: safeName,
    type: ChannelType.GuildText,
    topic: `ticket=1|owner:${user.id}|claimed:none|staff:${staffRoleId}|banner:${encodeURIComponent(bannerUrl)}`,
    permissionOverwrites: [
      { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels
        ]
      },
      {
        id: user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles
        ]
      },
      {
        id: staffRoleId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels
        ]
      }
    ]
  });

  await ticketChannel.send({
    content: `<@&${staffRoleId}> <@${user.id}> — القسم: **${item.label}**`
  });

  await ticketChannel.send({
    flags: COMPONENTS_V2_FLAG,
    components: buildTicketComponents(user.id, staffRoleId, bannerUrl, null)
  });

  return ticketChannel;
}

// ===== منطق الاستلام والإغلاق =====
async function claimTicket(channel, member, user) {
  const info = parseTopic(channel.topic);
  if (!info.isTicket) return { ok: false, msg: 'هذا الأمر يعمل داخل التذاكر فقط.' };
  if (!isStaffMember(member, [info.staffRoleId])) {
    return { ok: false, msg: 'هذا الإجراء للإدارة فقط.' };
  }
  if (info.claimedById) {
    return { ok: false, msg: `التذكرة مستلمة بالفعل بواسطة <@${info.claimedById}>.` };
  }

  // السماح للمستلم بالكتابة ومنع رتبة الإدارة من الكتابة مع إبقاء الرؤية
  await channel.permissionOverwrites.edit(info.staffRoleId, {
    ViewChannel: true,
    SendMessages: false
  });
  await channel.permissionOverwrites.edit(user.id, {
    ViewChannel: true,
    SendMessages: true,
    ReadMessageHistory: true,
    AttachFiles: true
  });

  const bannerMatch = (channel.topic || '').match(/banner:([^|]+)/);
  const bannerUrl = bannerMatch ? decodeURIComponent(bannerMatch[1]) : FALLBACK_BANNER_URL;

  await channel.setTopic(
    `ticket=1|owner:${info.ownerId}|claimed:${user.id}|staff:${info.staffRoleId}|banner:${encodeURIComponent(bannerUrl)}`
  );

  // تحديث رسالة البانل داخل التذكرة إن وجدت
  const messages = await channel.messages.fetch({ limit: 15 });
  const panelMsg = messages.find((m) => m.author.id === client.user.id && (m.flags?.bitfield & COMPONENTS_V2_FLAG));
  if (panelMsg) {
    await panelMsg.edit({
      flags: COMPONENTS_V2_FLAG,
      components: buildTicketComponents(info.ownerId, info.staffRoleId, bannerUrl, user.id)
    });
  }

  return { ok: true, msg: `تم استلام التذكرة بواسطة <@${user.id}>.` };
}

// ===== Ready =====
client.once('clientReady', async () => {
  ensureDataFile();
  console.log(`Logged in as ${client.user.tag}`);
  await registerCommands();
});

// ===== Interactions =====
client.on('interactionCreate', async (interaction) => {
  try {
    // 1) Slash Commands
    if (interaction.isChatInputCommand()) {
      const { name } = interaction;
      const guild = interaction.guild;
      const { db, guild: gData } = getGuildData(guild.id);

      if (name === 'ticket') {
        const channel = interaction.options.getChannel('channel', true);
        const image = interaction.options.getString('image', true).trim();
        const text = interaction.options.getString('text', true).trim();
        const type = interaction.options.getString('type', true);

        const setupKey = `${interaction.user.id}:${Date.now()}`;
        pendingTicketSetups.set(setupKey, { channelId: channel.id, image, text, type });

        const modal = new ModalBuilder()
          .setCustomId(`ticket_setup_modal:${setupKey}`)
          .setTitle(type === 'buttons' ? 'إعداد أزرار التكت (حد أقصى 2)' : 'إعداد خيارات التكت');

        const input = new TextInputBuilder()
          .setCustomId('items_raw')
          .setLabel('سطر لكل خيار: الاسم | الوصف | RoleID | Emoji')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setPlaceholder(
            type === 'buttons'
              ? 'مساعدة | فتح تذكرة | 1555497789754974218 | 🎫\nشراء | شراء رتبة | 1555497789754974218 | ⭐'
              : 'المساعدة | طلب دعم | 1555497789754974218 | 🎫\nإدارة عليا | دعم خاص | 1555497789754974218 | 👑'
          );

        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return;
      }

      if (name === 'timeout') {
        const user = interaction.options.getUser('user', true);
        const timeStr = interaction.options.getString('time', true);
        const ms = parseDurationToMs(timeStr);
        if (!ms) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'صيغة الوقت غير صحيحة (مثال: 10m, 1h, 1d).' });
        }
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'العضو غير موجود.' });
        await member.timeout(ms);
        return interaction.reply({ content: `** تم إعطاء تايم أوت لـ <@${user.id}> لمدة \`${timeStr}\` **` });
      }

      if (name === 'untimeout') {
        const user = interaction.options.getUser('user', true);
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'العضو غير موجود.' });
        await member.timeout(null);
        return interaction.reply({ content: `** تم ازالة ال