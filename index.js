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

const DEFAULT_STAFF_ROLE_ID = '1555497789754974218';
const FALLBACK_BANNER_URL =
  'https://cdn.discordapp.com/attachments/1555576062623350914/1585987745581629492/Picsart_26-12-25_14-30-59-347.png?ex=6b2fa9b0&is=6b2e5830&hm=25bbf60810d1ff03740bd217c7578b6d00d9cf18ecd9239b47816cf3ea5d7457&';

const TICKET_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

const COMPONENTS_V2_FLAG = 1 << 15;
const EPHEMERAL_FLAG = 1 << 6;
const DATA_PATH = path.join(__dirname, 'data.json');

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
      warns: {},
      points: {},
      ticketConfigs: {},
      ticketCooldowns: {}
    };
    saveData(db);
  }
  const g = db.guilds[guildId];
  if (typeof g.abbreviationsEnabled !== 'boolean') g.abbreviationsEnabled = true;
  if (!g.warns || typeof g.warns !== 'object') g.warns = {};
  if (!g.points || typeof g.points !== 'object') g.points = {};
  if (!g.ticketConfigs || typeof g.ticketConfigs !== 'object') g.ticketConfigs = {};
  if (!g.ticketCooldowns || typeof g.ticketCooldowns !== 'object') g.ticketCooldowns = {};
  return { db, guild: g };
}

function getPoints(gData, userId) {
  const val = Number(gData.points[userId] || 0);
  return Number.isFinite(val) ? val : 0;
}

function setPoints(db, gData, userId, value) {
  gData.points[userId] = Math.max(0, Math.floor(value));
  saveData(db);
  return gData.points[userId];
}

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

function formatRemainingTime(ms) {
  const totalSeconds = Math.max(1, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (hours > 0) parts.push(`${hours} ساعة`);
  if (minutes > 0) parts.push(`${minutes} دقيقة`);
  if (hours === 0 && seconds > 0) parts.push(`${seconds} ثانية`);
  return parts.join(' و ') || 'أقل من دقيقة';
}

function parseEmoji(raw, guild = null) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const customMatch = trimmed.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (customMatch) {
    return {
      animated: customMatch[1] === 'a',
      name: customMatch[2],
      id: customMatch[3]
    };
  }

  const colonMatch = trimmed.match(/^([a-zA-Z0-9_]+):(\d+)$/);
  if (colonMatch) {
    return {
      animated: false,
      name: colonMatch[1],
      id: colonMatch[2]
    };
  }

  if (/^\d{15,22}$/.test(trimmed)) {
    const cached = guild?.emojis?.cache?.get(trimmed);
    if (cached) {
      return {
        animated: Boolean(cached.animated),
        name: cached.name || 'emoji',
        id: cached.id
      };
    }
    return { name: 'emoji', id: trimmed };
  }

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

function extractChannelId(token) {
  if (!token) return null;
  const mentionMatch = token.match(/^<#(\d+)>$/);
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

function isUpperManagement(member) {
  if (!member) return false;
  return Boolean(
    member.permissions?.has(PermissionFlagsBits.Administrator) ||
    member.permissions?.has(PermissionFlagsBits.ManageGuild)
  );
}

function parseTopic(topic) {
  const safeTopic = typeof topic === 'string' ? topic : '';
  const owner = safeTopic.match(/owner:(\d+)/)?.[1] || null;
  const claimed = safeTopic.match(/claimed:(\d+|none)/)?.[1] || 'none';
  const staffRole = safeTopic.match(/staff:(\d+)/)?.[1] || DEFAULT_STAFF_ROLE_ID;
  const isTicket = safeTopic.includes('ticket=1');
  return {
    isTicket,
    ownerId: owner,
    claimedById: claimed === 'none' ? null : claimed,
    staffRoleId: staffRole
  };
}

function formatEmojiPreview(raw, guild = null) {
  if (!raw) return 'بدون';
  const parsed = parseEmoji(raw, guild);
  if (!parsed) return raw;
  if (parsed.id) return `${parsed.animated ? '<a:' : '<:'}${parsed.name}:${parsed.id}>`;
  return parsed.name;
}

function buildTicketBuilderComponents(sessionId, draft = null, guild = null) {
  if (!draft || !draft.type) {
    return [
      {
        type: 17,
        components: [
          { type: 10, content: '## 🛠️ مصمم التذاكر (Components V2)\nاختر نوع البانل اللي تبي تصممه داخل الصندوق (للإدارة العليا فقط):' },
          { type: 14, divider: true, spacing: 1 },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: ButtonStyle.Primary,
                label: 'أزرار (حد أقصى 2)',
                custom_id: `ticket_builder_type:${sessionId}:buttons`
              },
              {
                type: 2,
                style: ButtonStyle.Secondary,
                label: 'قائمة منسدلة',
                custom_id: `ticket_builder_type:${sessionId}:menu`
              },
              {
                type: 2,
                style: ButtonStyle.Danger,
                label: 'إلغاء',
                custom_id: `ticket_builder_cancel:${sessionId}`
              }
            ]
          }
        ]
      }
    ];
  }

  const maxItems = draft.type === 'buttons' ? 2 : 25;
  const items = Array.isArray(draft.items) ? draft.items : [];
  const itemsSummary = items.length
    ? items
        .map(
          (it, i) =>
            `${i + 1}. **${it.label}** — الوصف: \`${it.desc}\` — الرتبة: <@&${it.roleId}> — الإيموجي: ${formatEmojiPreview(it.emojiRaw, guild)}`
        )
        .join('\n')
    : 'لم يتم إضافة خيارات بعد.';

  const summaryText = [
    `## 🎨 إعداد بانل التذاكر (${draft.type === 'buttons' ? 'أزرار' : 'قائمة منسدلة'})`,
    `**الروم:** <#${draft.channelId}>`,
    `**النص:** ${draft.text || 'غير محدد'}`,
    `**الصورة:** ${draft.image ? 'محددة' : 'الافتراضية'}`,
    `**الخيارات (${items.length}/${maxItems}):**`,
    itemsSummary
  ].join('\n');

  return [
    {
      type: 17,
      components: [
        { type: 10, content: summaryText },
        { type: 14, divider: true, spacing: 1 },
        {
          type: 1,
          components: [
            {
              type: 2,
              style: ButtonStyle.Secondary,
              label: 'تعديل النص والروم والصورة',
              custom_id: `ticket_builder_meta:${sessionId}`
            },
            {
              type: 2,
              style: ButtonStyle.Primary,
              label: 'إضافة / تعديل خيار (رتبة + إيموجي)',
              custom_id: `ticket_builder_add_item:${sessionId}`
            },
            {
              type: 2,
              style: ButtonStyle.Success,
              label: 'إرسال البانل',
              custom_id: `ticket_builder_publish:${sessionId}`
            }
          ]
        },
        {
          type: 1,
          components: [
            {
              type: 2,
              style: ButtonStyle.Secondary,
              label: 'حذف آخر خيار',
              custom_id: `ticket_builder_pop_item:${sessionId}`
            },
            {
              type: 2,
              style: ButtonStyle.Secondary,
              label: 'تغيير النوع',
              custom_id: `ticket_builder_back:${sessionId}`
            },
            {
              type: 2,
              style: ButtonStyle.Danger,
              label: 'إلغاء',
              custom_id: `ticket_builder_cancel:${sessionId}`
            }
          ]
        }
      ]
    }
  ];
}

function buildPanelComponents(configId, config, guild = null) {
  const bannerUrl = config.image || FALLBACK_BANNER_URL;
  const textContent = config.text || 'قم باختيار قسم التذكرة المناسب لك';

  const containerComponents = [
    { type: 12, items: [{ media: { url: bannerUrl } }] },
    { type: 10, content: textContent },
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
      const emoji = parseEmoji(item.emojiRaw, guild);
      if (emoji) btn.emoji = emoji;
      return btn;
    });
    containerComponents.push({ type: 1, components: buttons });
  } else {
    const options = config.items.slice(0, 25).map((item, idx) => {
      const opt = {
        label: item.label,
        description: item.desc,
        value: `${configId}:${idx}`
      };
      const emoji = parseEmoji(item.emojiRaw, guild);
      if (emoji) opt.emoji = emoji;
      return opt;
    });
    containerComponents.push({
      type: 1,
      components: [
        {
          type: 3,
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
    ? { type: 2, style: ButtonStyle.Secondary, label: 'التكت مستلمة!', custom_id: 'ticket_claim', disabled: true }
    : { type: 2, style: ButtonStyle.Success, label: 'استلام', custom_id: 'ticket_claim', disabled: false };
  const closeBtn = { type: 2, style: ButtonStyle.Danger, label: 'إغلاق', custom_id: 'ticket_close_ask' };
  const footerText = isClaimed
    ? `الإدارة: <@&${staffRoleId}> | العضو: <@${ownerId}> | المستلم: <@${claimedById}>`
    : `الإدارة: <@&${staffRoleId}> | العضو: <@${ownerId}>`;

  return [
    {
      type: 17,
      components: [
        { type: 12, items: [{ media: { url: bannerUrl || FALLBACK_BANNER_URL } }] },
        { type: 10, content: '# مرحباً بك في التذكرة' },
        { type: 14, divider: true, spacing: 1 },
        { type: 1, components: [claimBtn, closeBtn] },
        { type: 14, divider: true, spacing: 1 },
        { type: 10, content: footerText }
      ]
    }
  ];
}

function buildCloseConfirmComponents() {
  return [
    {
      type: 17,
      components: [
        { type: 10, content: '⚠️ هل أنت متأكد من إغلاق وحذف هذه التذكرة نهائياً؟' },
        {
          type: 1,
          components: [
            { type: 2, style: ButtonStyle.Danger, label: 'تأكيد الحذف', custom_id: 'ticket_close_confirm' },
            { type: 2, style: ButtonStyle.Secondary, label: 'إلغاء', custom_id: 'ticket_close_cancel' }
          ]
        }
      ]
    }
  ];
}

const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Bot is running!'));
app.listen(PORT, () => console.log(`Web server on ${PORT}`));

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

const pendingTicketSetups = new Map();

async function registerCommands() {
  const commands = [
    new SlashCommandBuilder()
      .setName('ticket').setDescription('إرسال بانل التذاكر')
      .addChannelOption((o) => o.setName('channel').setDescription('الروم').addChannelTypes(ChannelType.GuildText).setRequired(true))
      .addStringOption((o) => o.setName('image').setDescription('رابط الصورة').setRequired(true))
      .addStringOption((o) => o.setName('text').setDescription('النص').setRequired(true))
      .addStringOption((o) => o.setName('type').setDescription('النوع').addChoices({ name: 'buttons', value: 'buttons' }, { name: 'menu', value: 'menu' }).setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    new SlashCommandBuilder().setName('timeout').setDescription('تايم أوت').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).addStringOption((o) => o.setName('time').setDescription('المدة').setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
    new SlashCommandBuilder().setName('untimeout').setDescription('فك التايم').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
    new SlashCommandBuilder().setName('warn').setDescription('تحذير').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).addStringOption((o) => o.setName('reason').setDescription('السبب').setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
    new SlashCommandBuilder().setName('warns').setDescription('عرض التحذيرات').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
    new SlashCommandBuilder().setName('warnclear').setDescription('حذف تحذيرات').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).addIntegerOption((o) => o.setName('number').setDescription('العدد').setMinValue(1).setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
    new SlashCommandBuilder().setName('clear').setDescription('مسح رسائل').addIntegerOption((o) => o.setName('number').setDescription('العدد').setMinValue(1).setMaxValue(100).setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    new SlashCommandBuilder().setName('ban').setDescription('حظر').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).addStringOption((o) => o.setName('time').setDescription('المدة').setRequired(false)).setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),
    new SlashCommandBuilder().setName('unban').setDescription('فك الحظر').addStringOption((o) => o.setName('user').setDescription('ID').setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),
    new SlashCommandBuilder().setName('kick').setDescription('طرد').addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.KickMembers),
    new SlashCommandBuilder().setName('lock').setDescription('قفل الروم').setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
    new SlashCommandBuilder().setName('unlock').setDescription('فتح الروم').setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
    new SlashCommandBuilder()
      .setName('nick')
      .setDescription('تغيير الاسم أو إرجاعه للاسم الأساسي')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addStringOption((o) => o.setName('name').setDescription('الاسم الجديد (اتركه فارغاً لإرجاع الاسم الأساسي)').setRequired(false))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames),
    new SlashCommandBuilder().setName('abbreviation').setDescription('الاختصارات').addStringOption((o) => o.setName('stats').setDescription('نعم/لا').addChoices({ name: 'نعم', value: 'yes' }, { name: 'لا', value: 'no' }).setRequired(true)).setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    new SlashCommandBuilder()
      .setName('points')
      .setDescription('عرض نقاطك أو نقاط إداري')
      .addUserOption((o) => o.setName('user').setDescription('العضو (اختياري)').setRequired(false)),
    new SlashCommandBuilder()
      .setName('points-add')
      .setDescription('إضافة نقاط لإداري')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('العدد').setMinValue(1).setRequired(false))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
    new SlashCommandBuilder()
      .setName('points-remove')
      .setDescription('خصم نقاط من إداري')
      .addUserOption((o) => o.setName('user').setDescription('العضو').setRequired(true))
      .addIntegerOption((o) => o.setName('amount').setDescription('العدد').setMinValue(1).setRequired(false))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  ];

  const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(client.user.id), { body: commands.map((c) => c.toJSON()) });
  console.log('Registered all slash commands.');
}

function checkTicketCooldown(guildId, userId) {
  const { guild: gData } = getGuildData(guildId);
  const lastOpened = Number(gData.ticketCooldowns[userId] || 0);
  const elapsed = Date.now() - lastOpened;
  if (lastOpened > 0 && elapsed < TICKET_COOLDOWN_MS) {
    return { allowed: false, remainingMs: TICKET_COOLDOWN_MS - elapsed };
  }
  return { allowed: true, remainingMs: 0 };
}

function markTicketCooldown(guildId, userId) {
  const { db, guild: gData } = getGuildData(guildId);
  gData.ticketCooldowns[userId] = Date.now();
  saveData(db);
}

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
      { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
      { id: user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
      { id: staffRoleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] }
    ]
  });

  markTicketCooldown(guild.id, user.id);

  await ticketChannel.send({ content: `<@&${staffRoleId}> <@${user.id}> — القسم: **${item.label}**` });
  await ticketChannel.send({ flags: COMPONENTS_V2_FLAG, components: buildTicketComponents(user.id, staffRoleId, bannerUrl, null) });
  return ticketChannel;
}

async function claimTicket(channel, member, user) {
  const info = parseTopic(channel.topic);
  if (!info.isTicket) return { ok: false, msg: 'هذا الأمر يعمل داخل التذاكر فقط.' };
  if (!isStaffMember(member, [info.staffRoleId])) return { ok: false, msg: 'هذا الإجراء للإدارة فقط.' };
  if (info.claimedById) return { ok: false, msg: `التذكرة مستلمة بالفعل بواسطة <@${info.claimedById}>.` };

  await channel.permissionOverwrites.edit(info.staffRoleId, { ViewChannel: true, SendMessages: false });
  await channel.permissionOverwrites.edit(user.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true });

  const bannerMatch = (typeof channel.topic === 'string' ? channel.topic : '').match(/banner:([^|]+)/);
  const bannerUrl = bannerMatch ? decodeURIComponent(bannerMatch[1]) : FALLBACK_BANNER_URL;
  await channel.setTopic(`ticket=1|owner:${info.ownerId}|claimed:${user.id}|staff:${info.staffRoleId}|banner:${encodeURIComponent(bannerUrl)}`);

  const messages = await channel.messages.fetch({ limit: 15 });
  const panelMsg = messages.find((m) => m.author.id === client.user.id && (m.flags?.bitfield & COMPONENTS_V2_FLAG));
  if (panelMsg) {
    await panelMsg.edit({ flags: COMPONENTS_V2_FLAG, components: buildTicketComponents(info.ownerId, info.staffRoleId, bannerUrl, user.id) });
  }

  const { db, guild: gData } = getGuildData(channel.guild.id);
  const newPoints = setPoints(db, gData, user.id, getPoints(gData, user.id) + 1);

  return { ok: true, msg: `تم استلام التذكرة بواسطة <@${user.id}> وحصل على **+1** نقطة (المجموع: \`${newPoints}\`).` };
}

client.once('clientReady', async () => {
  ensureDataFile();
  console.log(`Logged in as ${client.user.tag}`);
  await registerCommands();
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      const { name } = interaction;
      const guild = interaction.guild;
      const { db, guild: gData } = getGuildData(guild.id);

      if (name === 'ticket') {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الأمر خاص بالإدارة العليا فقط.' });
        }
        const channel = interaction.options.getChannel('channel', true);
        const image = interaction.options.getString('image', true).trim();
        const text = interaction.options.getString('text', true).trim();
        const type = interaction.options.getString('type', true);
        const setupKey = `${interaction.user.id}:${Date.now()}`;
        pendingTicketSetups.set(setupKey, { channelId: channel.id, image, text, type });
        const modal = new ModalBuilder().setCustomId(`ticket_setup_modal:${setupKey}`).setTitle(type === 'buttons' ? 'إعداد أزرار التكت (حد أقصى 2)' : 'إعداد خيارات التكت');
        const input = new TextInputBuilder().setCustomId('items_raw').setLabel('الاسم | الوصف | RoleID | Emoji').setStyle(TextInputStyle.Paragraph).setRequired(true);
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        return interaction.showModal(modal);
      }
      if (name === 'timeout') {
        const user = interaction.options.getUser('user', true);
        const timeStr = interaction.options.getString('time', true);
        const ms = parseDurationToMs(timeStr);
        if (!ms) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'صيغة الوقت غير صحيحة.' });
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
        return interaction.reply({ content: `** تم ازالة التايم عن <@${user.id}> **` });
      }
      if (name === 'warn') {
        const user = interaction.options.getUser('user', true);
        const reason = interaction.options.getString('reason', true);
        if (!gData.warns[user.id]) gData.warns[user.id] = [];
        gData.warns[user.id].push({ reason, moderatorId: interaction.user.id, date: Date.now() });
        saveData(db);
        return interaction.reply({ content: `** تم تحذير <@${user.id}> السبب: ${reason}` });
      }
      if (name === 'warns') {
        const user = interaction.options.getUser('user', true);
        return interaction.reply({ content: `** عدد تحذيرات <@${user.id}> هي ${(gData.warns[user.id] || []).length} **` });
      }
      if (name === 'warnclear') {
        const user = interaction.options.getUser('user', true);
        const num = interaction.options.getInteger('number', true);
        const list = gData.warns[user.id] || [];
        const removed = Math.min(num, list.length);
        gData.warns[user.id] = list.slice(0, list.length - removed);
        saveData(db);
        return interaction.reply({ content: `** تم تنظيف \` ${removed} \` تحذيرات <@${user.id}> **` });
      }
      if (name === 'clear') {
        const num = interaction.options.getInteger('number', true);
        const deleted = await interaction.channel.bulkDelete(num, true);
        const msg = await interaction.reply({ content: `** تم مسح ${deleted.size} من الرسائل بواسطه <@${interaction.user.id}> **`, fetchReply: true });
        setTimeout(() => msg.delete().catch(() => {}), 10000);
        return;
      }
      if (name === 'ban') {
        const user = interaction.options.getUser('user', true);
        await guild.members.ban(user.id);
        return interaction.reply({ content: `** تم تبنيد <@${user.id}> بواسطة <@${interaction.user.id}> **` });
      }
      if (name === 'unban') {
        const userId = interaction.options.getString('user', true).trim();
        await guild.bans.remove(userId);
        return interaction.reply({ content: `** تم فك الباند عن <@${userId}> **` });
      }
      if (name === 'kick') {
        const user = interaction.options.getUser('user', true);
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'العضو غير موجود.' });
        await member.kick();
        return interaction.reply({ content: `** تم طرد <@${user.id}> بواسطة <@${interaction.user.id}> **` });
      }
      if (name === 'lock') {
        await interaction.channel.permissionOverwrites.edit(guild.id, { SendMessages: false });
        return interaction.reply({ content: '** تم قفل الروم **' });
      }
      if (name === 'unlock') {
        await interaction.channel.permissionOverwrites.edit(guild.id, { SendMessages: null });
        return interaction.reply({ content: '** تم فتح الروم **' });
      }
      if (name === 'nick') {
        const user = interaction.options.getUser('user', true);
        const nickRaw = interaction.options.getString('name');
        const nick = nickRaw && nickRaw.trim() ? nickRaw.trim() : null;
        const member = await guild.members.fetch(user.id).catch(() => null);
        if (!member) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'العضو غير موجود.' });
        await member.setNickname(nick);
        if (!nick) {
          return interaction.reply({ content: `** تم إرجاع اسم <@${user.id}> إلى اسمه الأساسي **` });
        }
        return interaction.reply({ content: `** تم تغيير اسم <@${user.id}> إلى \`${nick}\` **` });
      }
      if (name === 'abbreviation') {
        const stats = interaction.options.getString('stats', true);
        gData.abbreviationsEnabled = stats === 'yes';
        saveData(db);
        return interaction.reply({ content: `** تم ${stats === 'yes' ? 'تفعيل' : 'تعطيل'} الاختصارات **` });
      }
      if (name === 'points') {
        const target = interaction.options.getUser('user') || interaction.user;
        const pts = getPoints(gData, target.id);
        return interaction.reply({ content: `** نقاط <@${target.id}> الحالية هي: \`${pts}\` **` });
      }
      if (name === 'points-add') {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الأمر للإدارة العليا فقط.' });
        }
        const target = interaction.options.getUser('user', true);
        const amount = interaction.options.getInteger('amount') ?? 1;
        const newPts = setPoints(db, gData, target.id, getPoints(gData, target.id) + amount);
        return interaction.reply({ content: `** تم إضافة \`${amount}\` نقطة إلى <@${target.id}> (المجموع: \`${newPts}\`) **` });
      }
      if (name === 'points-remove') {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الأمر للإدارة العليا فقط.' });
        }
        const target = interaction.options.getUser('user', true);
        const amount = interaction.options.getInteger('amount') ?? 1;
        const newPts = setPoints(db, gData, target.id, getPoints(gData, target.id) - amount);
        return interaction.reply({ content: `** تم خصم \`${amount}\` نقطة من <@${target.id}> (المجموع: \`${newPts}\`) **` });
      }
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('ticket_builder_meta_modal:')) {
      if (!isUpperManagement(interaction.member)) {
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
      }
      const sessionId = interaction.customId.replace('ticket_builder_meta_modal:', '');
      const draft = pendingTicketSetups.get(sessionId) || {
        channelId: interaction.channelId,
        type: 'menu',
        image: FALLBACK_BANNER_URL,
        text: 'قم باختيار قسم التذكرة المناسب لك',
        items: []
      };
      const channelInput = interaction.fields.getTextInputValue('channel_id').trim();
      draft.channelId = extractChannelId(channelInput) || interaction.channelId;
      draft.image = interaction.fields.getTextInputValue('image').trim() || FALLBACK_BANNER_URL;
      draft.text = interaction.fields.getTextInputValue('text').trim() || 'قم باختيار قسم التذكرة المناسب لك';
      pendingTicketSetups.set(sessionId, draft);

      if (interaction.message) {
        await interaction.message.edit({
          flags: COMPONENTS_V2_FLAG,
          components: buildTicketBuilderComponents(sessionId, draft, interaction.guild)
        }).catch(() => {});
      }
      return interaction.reply({ flags: EPHEMERAL_FLAG, content: '✅ تم تحديث بيانات البانل.' });
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('ticket_builder_item_modal:')) {
      if (!isUpperManagement(interaction.member)) {
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
      }
      const sessionId = interaction.customId.replace('ticket_builder_item_modal:', '');
      const draft = pendingTicketSetups.get(sessionId) || {
        channelId: interaction.channelId,
        type: 'menu',
        image: FALLBACK_BANNER_URL,
        text: 'قم باختيار قسم التذكرة المناسب لك',
        items: []
      };
      const label = interaction.fields.getTextInputValue('label').trim().slice(0, 80) || 'قسم';
      const desc = interaction.fields.getTextInputValue('desc').trim().slice(0, 100) || 'فتح تذكرة';
      const roleRaw = interaction.fields.getTextInputValue('role_id').trim();
      const roleId = /^\d{15,22}$/.test(roleRaw) ? roleRaw : DEFAULT_STAFF_ROLE_ID;
      const emojiRaw = interaction.fields.getTextInputValue('emoji').trim();

      const maxItems = draft.type === 'buttons' ? 2 : 25;
      draft.items = [...(draft.items || []), { label, desc, roleId, emojiRaw }].slice(0, maxItems);
      pendingTicketSetups.set(sessionId, draft);

      if (interaction.message) {
        await interaction.message.edit({
          flags: COMPONENTS_V2_FLAG,
          components: buildTicketBuilderComponents(sessionId, draft, interaction.guild)
        }).catch(() => {});
      }
      return interaction.reply({ flags: EPHEMERAL_FLAG, content: `✅ تم إضافة القسم **${label}**.` });
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('ticket_builder_modal:')) {
      if (!isUpperManagement(interaction.member)) {
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
      }
      const restId = interaction.customId.replace('ticket_builder_modal:', '');
      const [sessionId, type] = restId.split(':');
      const session = pendingTicketSetups.get(sessionId);
      if (session) pendingTicketSetups.delete(sessionId);

      const channelInput = interaction.fields.getTextInputValue('channel_id').trim();
      const channelId = extractChannelId(channelInput) || interaction.channel.id;
      const image = interaction.fields.getTextInputValue('image').trim() || FALLBACK_BANNER_URL;
      const text = interaction.fields.getTextInputValue('text').trim() || 'قم باختيار قسم التذكرة المناسب لك';
      const items = parseTicketOptionsInput(interaction.fields.getTextInputValue('items_raw'));

      if (!items.length) {
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'أدخل خياراً واحداً على الأقل.' });
      }

      const { db, guild: gData } = getGuildData(interaction.guild.id);
      const configId = `${Date.now()}`;
      const config = {
        type: type === 'buttons' ? 'buttons' : 'menu',
        image,
        text,
        items: type === 'buttons' ? items.slice(0, 2) : items.slice(0, 25)
      };
      gData.ticketConfigs[configId] = config;
      saveData(db);

      const targetChannel = await interaction.guild.channels.fetch(channelId).catch(() => null);
      if (!targetChannel || !targetChannel.isTextBased()) {
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'لم يتم العثور على الروم.' });
      }

      await targetChannel.send({ flags: COMPONENTS_V2_FLAG, components: buildPanelComponents(configId, config, interaction.guild) });
      return interaction.reply({ flags: EPHEMERAL_FLAG, content: `✅ تم إرسال بانل التذاكر إلى <#${targetChannel.id}>.` });
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith('ticket_setup_modal:')) {
      const setupKey = interaction.customId.replace('ticket_setup_modal:', '');
      const setup = pendingTicketSetups.get(setupKey);
      pendingTicketSetups.delete(setupKey);
      if (!setup) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'انتهت صلاحية الإعداد.' });
      const items = parseTicketOptionsInput(interaction.fields.getTextInputValue('items_raw'));
      if (!items.length) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'أدخل خياراً واحداً على الأقل.' });
      const { db, guild: gData } = getGuildData(interaction.guild.id);
      const configId = `${Date.now()}`;
      const config = { type: setup.type, image: setup.image, text: setup.text, items: setup.type === 'buttons' ? items.slice(0, 2) : items.slice(0, 25) };
      gData.ticketConfigs[configId] = config;
      saveData(db);
      const targetChannel = await interaction.guild.channels.fetch(setup.channelId).catch(() => null);
      if (!targetChannel) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'لم يتم العثور على الروم.' });
      await targetChannel.send({ flags: COMPONENTS_V2_FLAG, components: buildPanelComponents(configId, config, interaction.guild) });
      return interaction.reply({ flags: EPHEMERAL_FLAG, content: `تم إرسال البانل إلى <#${targetChannel.id}>.` });
    }

    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('ticket_open_menu:')) {
      const cd = checkTicketCooldown(interaction.guild.id, interaction.user.id);
      if (!cd.allowed) {
        return interaction.reply({
          flags: EPHEMERAL_FLAG,
          content: `⏳ لا يمكنك فتح تذكرة أخرى الآن. يرجى الانتظار **${formatRemainingTime(cd.remainingMs)}**.`
        });
      }
      const [configId, idxStr] = interaction.values[0].split(':');
      const { guild: gData } = getGuildData(interaction.guild.id);
      const item = gData.ticketConfigs[configId]?.items?.[Number(idxStr)];
      if (!item) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'إعداد التذكرة غير موجود.' });
      const ticketChannel = await createTicketChannel(interaction.guild, interaction.user, gData.ticketConfigs[configId], item);
      return interaction.reply({ flags: EPHEMERAL_FLAG, content: `تم فتح تذكرتك: <#${ticketChannel.id}>` });
    }

    if (interaction.isButton()) {
      const id = interaction.customId;

      if (id.startsWith('ticket_builder_type:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا المصمم خاص بالإدارة العليا فقط.' });
        }
        const [, sessionId, type] = id.split(':');
        const existing = pendingTicketSetups.get(sessionId) || {
          channelId: interaction.channelId,
          image: FALLBACK_BANNER_URL,
          text: 'قم باختيار قسم التذكرة المناسب لك',
          items: []
        };
        const maxItems = type === 'buttons' ? 2 : 25;
        const draft = {
          ...existing,
          type,
          items: (existing.items || []).slice(0, maxItems)
        };
        pendingTicketSetups.set(sessionId, draft);
        return interaction.update({
          flags: COMPONENTS_V2_FLAG,
          components: buildTicketBuilderComponents(sessionId, draft, interaction.guild)
        });
      }

      if (id.startsWith('ticket_builder_back:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
        }
        const sessionId = id.replace('ticket_builder_back:', '');
        const existing = pendingTicketSetups.get(sessionId) || { channelId: interaction.channelId, items: [] };
        pendingTicketSetups.set(sessionId, { ...existing, type: null });
        return interaction.update({
          flags: COMPONENTS_V2_FLAG,
          components: buildTicketBuilderComponents(sessionId, null, interaction.guild)
        });
      }

      if (id.startsWith('ticket_builder_meta:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
        }
        const sessionId = id.replace('ticket_builder_meta:', '');
        const draft = pendingTicketSetups.get(sessionId) || {
          channelId: interaction.channelId,
          image: FALLBACK_BANNER_URL,
          text: 'قم باختيار قسم التذكرة المناسب لك',
          items: []
        };
        pendingTicketSetups.set(sessionId, draft);

        const modal = new ModalBuilder()
          .setCustomId(`ticket_builder_meta_modal:${sessionId}`)
          .setTitle('تعديل بيانات البانل');

        const channelInput = new TextInputBuilder()
          .setCustomId('channel_id')
          .setLabel('الروم (ID أو منشن)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(draft.channelId || interaction.channelId);

        const imageInput = new TextInputBuilder()
          .setCustomId('image')
          .setLabel('رابط الصورة (اختياري)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(draft.image || FALLBACK_BANNER_URL);

        const textInput = new TextInputBuilder()
          .setCustomId('text')
          .setLabel('النص داخل الصندوق')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setValue(draft.text || 'قم باختيار قسم التذكرة المناسب لك');

        modal.addComponents(
          new ActionRowBuilder().addComponents(channelInput),
          new ActionRowBuilder().addComponents(imageInput),
          new ActionRowBuilder().addComponents(textInput)
        );
        return interaction.showModal(modal);
      }

      if (id.startsWith('ticket_builder_add_item:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
        }
        const sessionId = id.replace('ticket_builder_add_item:', '');
        const draft = pendingTicketSetups.get(sessionId) || {
          channelId: interaction.channelId,
          type: 'menu',
          items: []
        };
        const maxItems = draft.type === 'buttons' ? 2 : 25;
        if ((draft.items || []).length >= maxItems) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: `وصلت للحد الأقصى للخيارات (${maxItems}).` });
        }
        pendingTicketSetups.set(sessionId, draft);

        const modal = new ModalBuilder()
          .setCustomId(`ticket_builder_item_modal:${sessionId}`)
          .setTitle('إضافة قسم / خيار جديد');

        const labelInput = new TextInputBuilder()
          .setCustomId('label')
          .setLabel('اسم القسم')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const descInput = new TextInputBuilder()
          .setCustomId('desc')
          .setLabel('وصف القسم')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue('فتح تذكرة');

        const roleInput = new TextInputBuilder()
          .setCustomId('role_id')
          .setLabel('آيدي رتبة الدعم الخاصة بالقسم')
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setValue(DEFAULT_STAFF_ROLE_ID);

        const emojiInput = new TextInputBuilder()
          .setCustomId('emoji')
          .setLabel('إيموجي (ID الإيموجي أو الإيموجي نفسه)')
          .setStyle(TextInputStyle.Short)
          .setRequired(false);

        modal.addComponents(
          new ActionRowBuilder().addComponents(labelInput),
          new ActionRowBuilder().addComponents(descInput),
          new ActionRowBuilder().addComponents(roleInput),
          new ActionRowBuilder().addComponents(emojiInput)
        );
        return interaction.showModal(modal);
      }

      if (id.startsWith('ticket_builder_pop_item:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
        }
        const sessionId = id.replace('ticket_builder_pop_item:', '');
        const draft = pendingTicketSetups.get(sessionId);
        if (!draft || !Array.isArray(draft.items) || !draft.items.length) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'لا يوجد خيارات لحذفها.' });
        }
        draft.items.pop();
        pendingTicketSetups.set(sessionId, draft);
        return interaction.update({
          flags: COMPONENTS_V2_FLAG,
          components: buildTicketBuilderComponents(sessionId, draft, interaction.guild)
        });
      }

      if (id.startsWith('ticket_builder_publish:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
        }
        const sessionId = id.replace('ticket_builder_publish:', '');
        const draft = pendingTicketSetups.get(sessionId);
        if (!draft || !draft.items || !draft.items.length) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'أضف خياراً واحداً على الأقل قبل الإرسال.' });
        }
        const { db, guild: gData } = getGuildData(interaction.guild.id);
        const configId = `${Date.now()}`;
        const config = {
          type: draft.type === 'buttons' ? 'buttons' : 'menu',
          image: draft.image || FALLBACK_BANNER_URL,
          text: draft.text || 'قم باختيار قسم التذكرة المناسب لك',
          items: draft.type === 'buttons' ? draft.items.slice(0, 2) : draft.items.slice(0, 25)
        };
        gData.ticketConfigs[configId] = config;
        saveData(db);

        const targetChannel = await interaction.guild.channels.fetch(draft.channelId || interaction.channelId).catch(() => null);
        if (!targetChannel || !targetChannel.isTextBased()) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'لم يتم العثور على الروم.' });
        }

        await targetChannel.send({
          flags: COMPONENTS_V2_FLAG,
          components: buildPanelComponents(configId, config, interaction.guild)
        });
        pendingTicketSetups.delete(sessionId);
        return interaction.update({
          flags: COMPONENTS_V2_FLAG,
          components: [{ type: 17, components: [{ type: 10, content: `✅ تم إرسال بانل التذاكر إلى <#${targetChannel.id}>.` }] }]
        });
      }

      if (id.startsWith('ticket_builder_cancel:')) {
        if (!isUpperManagement(interaction.member)) {
          return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'هذا الإجراء خاص بالإدارة العليا فقط.' });
        }
        const sessionId = id.replace('ticket_builder_cancel:', '');
        pendingTicketSetups.delete(sessionId);
        return interaction.update({
          flags: COMPONENTS_V2_FLAG,
          components: [{ type: 17, components: [{ type: 10, content: 'تم إلغاء تصميم التذكرة.' }] }]
        });
      }

      if (id.startsWith('ticket_open_btn:')) {
        const cd = checkTicketCooldown(interaction.guild.id, interaction.user.id);
        if (!cd.allowed) {
          return interaction.reply({
            flags: EPHEMERAL_FLAG,
            content: `⏳ لا يمكنك فتح تذكرة أخرى الآن. يرجى الانتظار **${formatRemainingTime(cd.remainingMs)}**.`
          });
        }
        const [, configId, idxStr] = id.split(':');
        const { guild: gData } = getGuildData(interaction.guild.id);
        const item = gData.ticketConfigs[configId]?.items?.[Number(idxStr)];
        if (!item) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'إعداد التذكرة غير موجود.' });
        const ticketChannel = await createTicketChannel(interaction.guild, interaction.user, gData.ticketConfigs[configId], item);
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: `تم فتح تذكرتك: <#${ticketChannel.id}>` });
      }
      if (id === 'ticket_claim') {
        const res = await claimTicket(interaction.channel, interaction.member, interaction.user);
        return interaction.reply({ flags: EPHEMERAL_FLAG, content: res.msg });
      }
      if (id === 'ticket_close_ask') {
        const info = parseTopic(interaction.channel.topic);
        if (!info.isTicket) return interaction.reply({ flags: EPHEMERAL_FLAG, content: 'داخل التذاكر فقط.' });
        return interaction.reply({ flags: COMPONENTS_V2_FLAG | EPHEMERAL_FLAG, components: buildCloseConfirmComponents() });
      }
      if (id === 'ticket_close_cancel') return interaction.update({ flags: COMPONENTS_V2_FLAG | EPHEMERAL_FLAG, components: [{ type: 17, components: [{ type: 10, content: 'تم إلغاء الإغلاق.' }] }] });
      if (id === 'ticket_close_confirm') {
        await interaction.update({ flags: COMPONENTS_V2_FLAG | EPHEMERAL_FLAG, components: [{ type: 17, components: [{ type: 10, content: 'جاري حذف التذكرة...' }] }] });
        setTimeout(() => interaction.channel.delete().catch(() => {}), 2000);
      }
    }
  } catch (err) {
    console.error('INTERACTION_ERR:', err?.code, err?.message || err);
    if (!interaction.replied && !interaction.deferred) await interaction.reply({ flags: EPHEMERAL_FLAG, content: 'صار خطأ أثناء تنفيذ العملية.' }).catch(() => {});
  }
});

client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;
  const content = message.content.trim();
  const info = parseTopic(message.channel.topic);

  if (content === '+استلم') {
    if (!info.isTicket) return;
    const res = await claimTicket(message.channel, message.member, message.author);
    return message.reply(res.msg);
  }
  if (content === '+اغلق') {
    if (!info.isTicket) return;
    const confirmMsg = await message.reply({ flags: COMPONENTS_V2_FLAG, components: buildCloseConfirmComponents() });
    const collector = confirmMsg.createMessageComponentCollector({ time: 30000 });
    collector.on('collect', async (i) => {
      if (i.user.id !== message.author.id && !isStaffMember(i.member, [info.staffRoleId])) return i.reply({ flags: EPHEMERAL_FLAG, content: 'ليس لديك صلاحية.' });
      if (i.customId === 'ticket_close_cancel') { collector.stop(); return i.update({ flags: COMPONENTS_V2_FLAG, components: [{ type: 17, components: [{ type: 10, content: 'تم إلغاء الإغلاق.' }] }] }); }
      if (i.customId === 'ticket_close_confirm') { collector.stop(); await i.update({ flags: COMPONENTS_V2_FLAG, components: [{ type: 17, components: [{ type: 10, content: 'جاري حذف التذكرة...' }] }] }); setTimeout(() => message.channel.delete().catch(() => {}), 2000); }
    });
    return;
  }

  const { db, guild: gData } = getGuildData(message.guild.id);
  if (!gData.abbreviationsEnabled) return;

  const args = content.split(/\s+/);
  const cmd = args[0].toLowerCase();

  try {
    // +ticket designer inside Components V2 container (upper management only)
    if (cmd === '+ticket' && isUpperManagement(message.member)) {
      const sessionId = `${message.author.id}:${Date.now()}`;
      pendingTicketSetups.set(sessionId, {
        ownerId: message.author.id,
        defaultChannelId: message.channel.id
      });
      return message.reply({
        flags: COMPONENTS_V2_FLAG,
        components: buildTicketBuilderComponents(sessionId)
      });
    }

    // Points shortcuts (+)
    if (cmd === '+points') {
      const userId = extractUserId(args[1]) || message.author.id;
      const pts = getPoints(gData, userId);
      return message.reply(`** نقاط <@${userId}> الحالية هي: \`${pts}\` **`);
    }
    if (cmd === '+points-add') {
      if (!isUpperManagement(message.member)) return;
      const userId = extractUserId(args[1]);
      const amount = parseInt(args[2], 10);
      if (!userId || !Number.isFinite(amount) || amount <= 0) return;
      const newPts = setPoints(db, gData, userId, getPoints(gData, userId) + amount);
      return message.reply(`** تم إضافة \`${amount}\` نقطة إلى <@${userId}> (المجموع: \`${newPts}\`) **`);
    }
    if (cmd === '+points-remove') {
      if (!isUpperManagement(message.member)) return;
      const userId = extractUserId(args[1]);
      const amount = parseInt(args[2], 10);
      if (!userId || !Number.isFinite(amount) || amount <= 0) return;
      const newPts = setPoints(db, gData, userId, getPoints(gData, userId) - amount);
      return message.reply(`** تم خصم \`${amount}\` نقطة من <@${userId}> (المجموع: \`${newPts}\`) **`);
    }

    // Unified (+) shortcuts for all commands
    if (cmd === '+timeout' && message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      const userId = extractUserId(args[1]);
      const timeStr = args[2];
      const ms = parseDurationToMs(timeStr);
      if (!userId || !ms) return;
      const member = await message.guild.members.fetch(userId).catch(() => null);
      if (!member) return;
      await member.timeout(ms);
      return message.reply(`** تم إعطاء تايم أوت لـ <@${userId}> لمدة \`${timeStr}\` **`);
    }
    if (cmd === '+untimeout' && message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      const userId = extractUserId(args[1]);
      if (!userId) return;
      const member = await message.guild.members.fetch(userId).catch(() => null);
      if (!member) return;
      await member.timeout(null);
      return message.reply(`** تم ازالة التايم عن <@${userId}> **`);
    }
    if (cmd === '+warn' && message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      const userId = extractUserId(args[1]);
      const reason = args.slice(2).join(' ') || 'بدون سبب';
      if (!userId) return;
      if (!gData.warns[userId]) gData.warns[userId] = [];
      gData.warns[userId].push({ reason, moderatorId: message.author.id, date: Date.now() });
      saveData(db);
      return message.reply(`** تم تحذير <@${userId}> السبب: ${reason}`);
    }
    if (cmd === '+warns' && message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      const userId = extractUserId(args[1]);
      if (!userId) return;
      return message.reply(`** عدد تحذيرات <@${userId}> هي ${(gData.warns[userId] || []).length} **`);
    }
    if (cmd === '+warnclear' && message.member.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      const userId = extractUserId(args[1]);
      const num = parseInt(args[2], 10);
      if (!userId || !num || num < 1) return;
      const list = gData.warns[userId] || [];
      const removed = Math.min(num, list.length);
      gData.warns[userId] = list.slice(0, list.length - removed);
      saveData(db);
      return message.reply(`** تم تنظيف \` ${removed} \` تحذيرات <@${userId}> **`);
    }
    if (cmd === '+clear' && message.member.permissions.has(PermissionFlagsBits.ManageMessages)) {
      const num = parseInt(args[1], 10);
      if (!num || num < 1 || num > 100) return;
      await message.delete().catch(() => {});
      const deleted = await message.channel.bulkDelete(num, true);
      const reply = await message.channel.send(`** تم مسح ${deleted.size} من الرسائل بواسطه <@${message.author.id}> **`);
      setTimeout(() => reply.delete().catch(() => {}), 10000);
      return;
    }
    if (cmd === '+ban' && message.member.permissions.has(PermissionFlagsBits.BanMembers)) {
      const userId = extractUserId(args[1]);
      if (!userId) return;
      await message.guild.members.ban(userId);
      return message.reply(`** تم تبنيد <@${userId}> بواسطة <@${message.author.id}> **`);
    }
    if (cmd === '+unban' && message.member.permissions.has(PermissionFlagsBits.BanMembers)) {
      const userId = args[1] ? args[1].trim() : null;
      if (!userId) return;
      await message.guild.bans.remove(userId);
      return message.reply(`** تم فك الباند عن <@${userId}> **`);
    }
    if (cmd === '+kick' && message.member.permissions.has(PermissionFlagsBits.KickMembers)) {
      const userId = extractUserId(args[1]);
      if (!userId) return;
      const member = await message.guild.members.fetch(userId).catch(() => null);
      if (!member) return;
      await member.kick();
      return message.reply(`** تم طرد <@${userId}> بواسطة <@${message.author.id}> **`);
    }
    if (cmd === '+lock' && message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
      await message.channel.permissionOverwrites.edit(message.guild.id, { SendMessages: false });
      return message.reply('** تم قفل الروم **');
    }
    if (cmd === '+unlock' && message.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
      await message.channel.permissionOverwrites.edit(message.guild.id, { SendMessages: null });
      return message.reply('** تم فتح الروم **');
    }
    if (cmd === '+nick' && message.member.permissions.has(PermissionFlagsBits.ManageNicknames)) {
      const userId = extractUserId(args[1]);
      if (!userId) return;
      const nick = args.slice(2).join(' ').trim() || null;
      const member = await message.guild.members.fetch(userId).catch(() => null);
      if (!member) return;
      await member.setNickname(nick);
      if (!nick) {
        return message.reply(`** تم إرجاع اسم <@${userId}> إلى اسمه الأساسي **`);
      }
      return message.reply(`** تم تغيير اسم <@${userId}> إلى \`${nick}\` **`);
    }
    if (cmd === '+abbreviation' && message.member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      const statsArg = (args[1] || '').toLowerCase();
      if (!['yes', 'no', 'نعم', 'لا'].includes(statsArg)) return;
      const enabled = statsArg === 'yes' || statsArg === 'نعم';
      gData.abbreviationsEnabled = enabled;
      saveData(db);
      return message.reply(`** تم ${enabled ? 'تفعيل' : 'تعطيل'} الاختصارات **`);
    }
  } catch (err) {
    console.error('CMD_ERR:', err?.message || err);
  }
});

client.login(process.env.DISCORD_TOKEN);
