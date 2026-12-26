const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  PermissionFlagsBits,
  MessageFlags,
  ChannelType,
  EmbedBuilder,
} = require('discord.js');
const { joinVoiceChannel, getVoiceConnection } = require('@discordjs/voice');

// ─────────────────────────────────────────────
//               CONFIGURATION
// ─────────────────────────────────────────────
function loadTokens() {
  const tokensFile = path.join(__dirname, "tokens.json");
  if (fs.existsSync(tokensFile)) {
    return JSON.parse(fs.readFileSync(tokensFile, "utf8"));
  }
  return JSON.parse(process.env.BOT_TOKENS || "[]");
}
const BOT_TOKENS = loadTokens();

// Tek örnek kilidi — ikinci bir süreç açılırsa kanal isimleri çakışmasın
const LOCK_FILE = path.join(__dirname, 'hang.lock');
try {
  if (fs.existsSync(LOCK_FILE)) {
    const oldPid = parseInt(fs.readFileSync(LOCK_FILE, 'utf8'), 10);
    let alive = false;
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid, 0); alive = true; } catch (e) {}
    }
    if (alive) {
      console.error(`[Lock] Another instance is already running (PID ${oldPid}). Exiting.`);
      process.exit(0);
    }
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
  process.on('exit', () => { try { fs.unlinkSync(LOCK_FILE); } catch (e) {} });
} catch (e) {
  console.error('[Lock] Could not write lock file:', e.message);
}

const VOICE_CHANNEL_IDS = [
  '1536045238429163700',
  '1533942754424520714',
  '1536045225431273502',
];

const LEVEL_UP_CHANNEL_ID = '1536044926842699806';
const RANK_CHECK_CHANNEL_ID = '1536044908891209798';
const SHUTDOWN_OWNER_ID = '707269247532793858';
const IMAGE_ONLY_CHANNEL_ID = '1536045116660256808';
const APPLICATION_CHANNEL_ID = '1586109963703685160';
const APPLICATION_DM_USER_ID = '707269247532793858';
const APPLICATION_FIELDS = ['staff', 'bot tester', 'tier tester'];
const INTERVAL_MS = 300 * 1000; // 5 dakika — sadece isim güncelleme
const DATA_FILE = path.join(__dirname, 'data.json');

// ── TIER TEST SİSTEMİ ──
const TIER_STAFF_ROLE_ID = '1584178062826676225';
const TIER_CMD_CHANNEL_ID = '1584178249334784060';
const SUS_EXEMPT_ROLE_ID = '1536039908966277140';
const VOICE_GUARD_CHANNEL_ID = '1584181093567828069';
const VOICE_REDIRECT_CHANNEL_ID = '1536058056335560805';
const TIER_PANEL_CHANNEL_ID = '1584178854753210388';
const TIER_LOG_CHANNEL_ID = '1584183337273139383';
const TIER_BASE_ROLE_ID = '1536042280266235905';
const TIER_TIERS = ['lt5', 'mt5', 'ht5', 'lt4', 'mt4', 'ht4', 'lt3', 'mt3'];

// ── EVENT SİSTEMİ ──
const EVENT_CHANNEL_ID = '1584184885797462218';
const EVENT_ROLE_ID = '1584185485297844334';
const EVENT_CMD_ROLE_ID = '1536039014954434754';

// ─────────────────────────────────────────────
//               JSON PERSISTENCE
// ─────────────────────────────────────────────
let db = {
  userLastMessages: {}, // userId  -> lastMessageText
  userPoints: {}, // userId  -> totalPoints
  userLevels: {}, // userId  -> currentLevel
  levelRoles: {}, // level (string) -> roleId
  tierPanel: null, // { msgId, starters: [userId] }
  tierQueue: [], // [userId] — sıraya katılan testerlar
  tierTickets: {}, // channelId -> { testerId, watcherId, msgId }
  tierVotes: {}, // channelId -> { candidateId, presserId, yes:[], no:[], voteMsgId }
  eventMenuMsgId: null,
  activeEvents: {}, // messageId -> { end }
  eventJoiners: {}, // messageId -> [userId]
};

function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      db = {
        userLastMessages: parsed.userLastMessages || {},
        userPoints: parsed.userPoints || {},
        userLevels: parsed.userLevels || {},
        levelRoles: parsed.levelRoles || {},
        tierPanel: parsed.tierPanel || null,
        tierQueue: parsed.tierQueue || [],
        tierTickets: parsed.tierTickets || {},
        tierVotes: parsed.tierVotes || {},
        eventMenuMsgId: parsed.eventMenuMsgId || null,
        activeEvents: parsed.activeEvents || {},
        eventJoiners: parsed.eventJoiners || {},
        susList: parsed.susList || [],
        susVotes: parsed.susVotes || {},
      };
    }
  } catch (e) {
    console.error('[DATA] Load error:', e.message);
  }
}

function saveData() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
  } catch (e) {
    console.error('[DATA] Save error:', e.message);
  }
}

loadData();

// ─────────────────────────────────────────────
//               HELPERS
// ─────────────────────────────────────────────
// Pick a random ready bot — used to spread API calls across all bots
function getRandomClient() {
  const ready = clients.filter(c => c.isReady());
  return ready.length ? ready[Math.floor(Math.random() * ready.length)] : null;
}
// Guild via random bot
function viaBot(guildId) {
  return getRandomClient()?.guilds.cache.get(guildId) ?? null;
}
// Channel via random bot
function viaBotChannel(guildId, channelId) {
  return viaBot(guildId)?.channels.cache.get(channelId) ?? null;
}
// Member via random bot (async fetch)
async function viaBotMember(guildId, memberId) {
  const g = viaBot(guildId);
  return g ? g.members.fetch(memberId).catch(() => null) : null;
}

function isGuardExempt(member) {
  return (
    member?.user?.bot ||
    member?.roles?.cache?.has(TIER_STAFF_ROLE_ID) ||
    member?.roles?.cache?.has(SUS_EXEMPT_ROLE_ID)
  );
}

function isOnSusList(member) {
  db.susList = db.susList || [];
  if (!db.susList.length || !member) return false;
  const uid = member.id;
  const uname = member.user.username.toLowerCase();
  const dname = member.displayName.toLowerCase();
  return db.susList.some((entry) => {
    const e = String(entry).toLowerCase();
    return (
      e === uid ||
      e === uname ||
      e === dname ||
      e === `name:${uname}` ||
      e === `name:${dname}`
    );
  });
}

async function moveGuardMember(member, guild) {
  if (!member?.voice?.channelId) return;
  try {
    await member.voice.setChannel(
      VOICE_REDIRECT_CHANNEL_ID,
      'Not on sus list',
    );
    console.log(`[VoiceGuard] Moved ${member.user.tag} to redirect channel.`);
    await member
      .send('⛔ You cannot use this voice chat — you have been moved to the designated channel.')
      .catch(() => {});
  } catch (e) {
    console.error('[VoiceGuard] Move failed:', e.message);
  }
}

async function sweepGuardChannel() {
  const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
  if (!guild) return;
  const ch = guild.channels.cache.get(VOICE_GUARD_CHANNEL_ID);
  if (!ch) return;
  for (const [, m] of ch.members) {
    if (isGuardExempt(m) || isOnSusList(m)) continue;
    await moveGuardMember(m, guild);
    await sleep(400);
  }
  return ch;
}

// Voice guard sweep scheduler: only runs while there is recent join
// activity in the protected channel (5s x4 burst, then every 3 min)
let guardSweepTimer = null;
let guardBurstLeft = 0;
let guardWatchUntil = 0;

function noteGuardActivity() {
  guardWatchUntil = Date.now() + 3 * 60 * 1000;
  if (!guardSweepTimer) {
    guardBurstLeft = 4;
    guardSweepTimer = setInterval(guardTick, 5000);
  } else if (guardBurstLeft === 0) {
    guardBurstLeft = 4;
    clearInterval(guardSweepTimer);
    guardSweepTimer = setInterval(guardTick, 5000);
  }
}

async function guardTick() {
  const ch = await sweepGuardChannel().catch(() => null);
  const active =
    Date.now() < guardWatchUntil || (ch && ch.members.size > 0);
  if (!active) {
    clearInterval(guardSweepTimer);
    guardSweepTimer = null;
    guardBurstLeft = 0;
    return;
  }
  if (guardBurstLeft > 0) {
    guardBurstLeft--;
    if (guardBurstLeft === 0 && guardSweepTimer) {
      clearInterval(guardSweepTimer);
      guardSweepTimer = setInterval(guardTick, 3 * 60 * 1000);
    }
  }
}

function getSimilarity(s1, s2) {
  if (!s1 && !s2) return 1;
  if (!s1 || !s2) return 0;
  const longer = s1.length >= s2.length ? s1 : s2;
  const shorter = s1.length >= s2.length ? s2 : s1;
  const len = longer.length;
  if (len === 0) return 1;

  const costs = Array.from({ length: shorter.length + 1 }, (_, i) => i);
  for (let i = 1; i <= longer.length; i++) {
    let prev = i;
    for (let j = 1; j <= shorter.length; j++) {
      const val =
        longer[i - 1] === shorter[j - 1]
          ? costs[j - 1]
          : 1 + Math.min(costs[j - 1], prev, costs[j]);
      costs[j - 1] = prev;
      prev = val;
    }
    costs[shorter.length] = prev;
  }
  return (len - costs[shorter.length]) / len;
}

function getRequiredPointsForLevel(lvl) {
  if (lvl <= 0) return 0;
  if (lvl === 1) return 4;
  let prev = 4,
    cur = 4;
  for (let l = 2; l <= lvl; l++) {
    cur = l >= 5 ? l * prev - 2 * prev : l * prev;
    prev = cur;
  }
  return cur;
}

// ─────────────────────────────────────────────
//              LEVEL ROLE SYSTEM
// ─────────────────────────────────────────────
const LEVEL_TAGS = [
  'Shadow', // 1
  'Ghost', // 2
  'Specter', // 3
  'Phantom', // 4
  'Wraith', // 5
  'Apex', // 6
  'Eclipse', // 7
  'Abyss', // 8
  'Void', // 9
  'Sovereign', // 10
  'Ascendant', // 11
  'Celestial', // 12
  'Eternal', // 13
  'Mythic', // 14
  'Transcendent', // 15
];

function getLevelTag(level) {
  if (level <= LEVEL_TAGS.length) return LEVEL_TAGS[level - 1];
  return `Tier ${level}`;
}

async function getOrCreateLevelRole(guild, level) {
  // Use a random bot's guild to spread API load
  const g = viaBot(guild.id) || guild;
  const savedId = db.levelRoles[String(level)];
  if (savedId) {
    const existing = g.roles.cache.get(savedId);
    if (existing) return existing;
  }

  const roleName = `╭───𒌋𒀖 「🜲・LEVEL ${level}丨${getLevelTag(level)}」`;
  const found = g.roles.cache.find(r => r.name === roleName);
  if (found) { db.levelRoles[String(level)] = found.id; saveData(); return found; }

  try {
    const role = await g.roles.create({ name: roleName, reason: `Auto-created for Level ${level}` });
    db.levelRoles[String(level)] = role.id;
    saveData();
    return role;
  } catch (err) {
    console.error(`[ROLE] Failed to create level ${level} role:`, err.message);
    return null;
  }
}

// ─────────────────────────────────────────────
//               PROGRESS BAR
// ─────────────────────────────────────────────
function buildProgressBar(current, max, length = 12) {
  const pct = Math.min(current / max, 1);
  const filled = Math.round(pct * length);
  const empty = length - filled;
  const bar = '█'.repeat(filled) + '░'.repeat(empty);
  return `\`${bar}\` **${Math.round(pct * 100)}%**`;
}

// Quick ephemeral embed reply
function reply(interaction, color, text) {
  const embed = new EmbedBuilder().setColor(color).setDescription(text);
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply({ embeds: [embed] }).catch(() => {});
  }
  return interaction.reply({
    embeds: [embed],
    flags: MessageFlags.Ephemeral,
  }).catch(() => {});
}

// ─────────────────────────────────────────────
//            TIER TEST SİSTEMİ
// ─────────────────────────────────────────────
function buildTierPanelEmbed(starterIds) {
  const m = starterIds.slice(0, 3).map((id) => `<@${id}>`);
  let by = '';
  if (m.length === 1) by = m[0];
  else if (m.length === 2) by = `${m[0]} and ${m[1]}`;
  else by = `${m[0]}, ${m[1]} and ${m[2]}`;

  return new EmbedBuilder()
    .setColor('#00FFA3')
    .setTitle('🎯 Tier Test Applications')
    .setDescription(
      `**Tier test applications have been opened by ${by}!**\nPress the button below to join the queue.`,
    )
    .setTimestamp();
}

function tierPanelComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('tier_queue_join')
        .setLabel('Join Queue')
        .setEmoji('📋')
        .setStyle(ButtonStyle.Success),
    ),
  ];
}

// Panel embed'ini starters listesine göre günceller; liste boşsa embed'i siler
async function syncTierPanel(guildId) {
  const panelCh = viaBotChannel(guildId, TIER_PANEL_CHANNEL_ID);
  db.tierPanel = db.tierPanel || { msgId: null, starters: [] };
  const starters = db.tierPanel.starters || [];

  if (starters.length === 0) {
    if (panelCh) {
      try {
        // Kayıtlı mesaj + kanaldaki tüm panel kopyalarını sil
        const recent = await panelCh.messages.fetch({ limit: 25 });
        const panels = recent.filter((msg) => {
          const hasBtn = msg.components.some((row) =>
            row.components.some((c) => c.customId === 'tier_queue_join'),
          );
          const hasTitle = msg.embeds.some((e) =>
            (e.title || '').includes('Tier Test Applications'),
          );
          return hasBtn || hasTitle || msg.id === db.tierPanel.msgId;
        });
        for (const m of panels.values()) await m.delete().catch(() => {});
      } catch (_) {
        if (db.tierPanel.msgId) {
          try {
            const m = await panelCh.messages.fetch(db.tierPanel.msgId);
            await m.delete();
          } catch (_) {}
        }
      }
    }
    db.tierPanel.msgId = null;
    saveData();
    return;
  }

  if (!panelCh) return;
  const embed = buildTierPanelEmbed(starters);
  const comps = tierPanelComponents();
  let done = false;
  if (db.tierPanel.msgId) {
    try {
      const m = await panelCh.messages.fetch(db.tierPanel.msgId);
      await m.edit({ embeds: [embed], components: comps });
      done = true;
    } catch (_) {}
  }
  if (!done) {
    // Kanaldaki mevcut panel embed'ini bul — yenisini atma, eskisini düzenle
    try {
      const recent = await panelCh.messages.fetch({ limit: 25 });
      const panels = recent.filter((msg) => {
        const hasBtn = msg.components.some((row) =>
          row.components.some((c) => c.customId === 'tier_queue_join'),
        );
        const hasTitle = msg.embeds.some((e) =>
          (e.title || '').includes('Tier Test Applications'),
        );
        return hasBtn || hasTitle;
      });
      if (panels.size > 0) {
        const sorted = [...panels.values()].sort(
          (a, b) => a.createdTimestamp - b.createdTimestamp,
        );
        const keep = sorted[0];
        await keep.edit({ embeds: [embed], components: comps }).catch(() => {});
        db.tierPanel.msgId = keep.id;
        // Fazla kopya panel varsa temizle
        for (const dup of sorted.slice(1))
          await dup.delete().catch(() => {});
        done = true;
      }
    } catch (_) {}
  }
  if (!done) {
    const m = await panelCh
      .send({ embeds: [embed], components: comps })
      .catch(() => null);
    if (m) db.tierPanel.msgId = m.id;
  }
  saveData();
}

function tierTicketComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('tier_close')
        .setLabel('Close Ticket')
        .setEmoji('🔒')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('tier_tester')
        .setLabel('Assign Tester')
        .setEmoji('🧪')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('tier_rank')
        .setLabel('Assign Tier')
        .setEmoji('🎖️')
        .setStyle(ButtonStyle.Success),
    ),
  ];
}

function isTierStaff(member) {
  return (
    member?.roles?.cache?.has(TIER_STAFF_ROLE_ID) ||
    member?.permissions?.has(PermissionFlagsBits.Administrator)
  );
}

// Aynı anda açık ticket sayısı = "test başlat" yazan kişi sayısı (2,3,4,5...)
function tierMaxTickets() {
  const n = (db.tierPanel?.starters || []).length;
  return Math.max(1, n);
}

function buildTierTicketEmbed(testerId, watcherId) {
  return new EmbedBuilder()
    .setColor('#00FFA3')
    .setTitle('🎫 Tier Test Ticket')
    .setDescription(
      `**Tester:** <@${testerId}>\n**Next in queue:** ${watcherId ? `<@${watcherId}>` : '—'}`,
    )
    .addFields({
      name: 'Actions',
      value: '`Close Ticket`  `Assign Tester`  `Assign Tier`',
    })
    .setTimestamp();
}

// Tek bir tester için özel ticket kanalı açar
async function createTierTicket(g, guild, testerId, watcherId) {
  const testerMember = await viaBotMember(guild.id, testerId);
  if (!testerMember) return null;

  const panelCh = viaBotChannel(guild.id, TIER_PANEL_CHANNEL_ID);
  const parentId = panelCh?.parentId || null;

  const ch = await g.channels.create({
    name: `tier-test-${testerMember.user.username}`.slice(0, 90),
    type: ChannelType.GuildText,
    parent: parentId,
    permissionOverwrites: [
      {
        id: g.roles.everyone.id,
        deny: [PermissionFlagsBits.ViewChannel],
      },
      {
        id: testerId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
        ],
      },
      ...(watcherId
        ? [
            {
              id: watcherId,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ReadMessageHistory,
              ],
            },
          ]
        : []),
    ],
  });

  const msg = await ch.send({
    embeds: [buildTierTicketEmbed(testerId, watcherId)],
    components: tierTicketComponents(),
  });

  db.tierTickets[ch.id] = { testerId, watcherId, msgId: msg.id };
  return ch;
}

// Açık ticket'ların "sıradaki" izinlerini kuyrukla senkronlar,
// boş slotlar için yeni ticket açar (limit = test başlatan sayısı)
async function processTierQueue() {
  const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
  if (!guild) return;
  const g = viaBot(guild.id) || guild;
  db.tierQueue = db.tierQueue || [];
  const q = db.tierQueue;
  db.tierTickets = db.tierTickets || {};

  // 1) Mevcut ticket'ları doğrula ve sıradaki kişiyi güncelle
  for (const [chId, t] of Object.entries(db.tierTickets)) {
    const ch = g.channels.cache.get(chId);
    if (!ch) {
      const idx = q.indexOf(t.testerId);
      if (idx !== -1) q.splice(idx, 1);
      delete db.tierTickets[chId];
      continue;
    }

    const tIdx = q.indexOf(t.testerId);
    const watcherId = tIdx !== -1 ? q[tIdx + 1] || null : null;
    if ((t.watcherId || null) === watcherId) continue;

    const oldWatcher = t.watcherId || null;
    t.watcherId = watcherId;
    if (oldWatcher && oldWatcher !== watcherId)
      await ch.permissionOverwrites.delete(oldWatcher).catch(() => {});
    if (watcherId)
      await ch.permissionOverwrites
        .edit(watcherId, { ViewChannel: true })
        .catch(() => {});

    if (t.msgId) {
      const msg = await ch.messages.fetch(t.msgId).catch(() => null);
      if (msg)
        await msg
          .edit({
            embeds: [buildTierTicketEmbed(t.testerId, watcherId)],
            components: tierTicketComponents(),
          })
          .catch(() => {});
    }
  }

  // 2) Boş slotlar için yeni ticket aç
  const maxTickets = tierMaxTickets();
  let active = Object.keys(db.tierTickets).length;
  for (const testerId of [...q]) {
    if (active >= maxTickets) break;
    if (Object.values(db.tierTickets).some((t) => t.testerId === testerId))
      continue;
    const idx = q.indexOf(testerId);
    const watcherId = q[idx + 1] || null;

    try {
      const ch = await createTierTicket(g, guild, testerId, watcherId);
      if (ch) active++;
    } catch (e) {
      console.error('[TIER] Ticket creation error:', e.message);
    }
    await sleep(400); // rate limit koruması
  }
  saveData();
}

// Ticket'ı kapatır, tester'ı kuyruktan çıkarır ve sıradakini işler
async function closeTierTicket(channelId) {
  db.tierQueue = db.tierQueue || [];
  const t = (db.tierTickets || {})[channelId];
  if (t) {
    const idx = db.tierQueue.indexOf(t.testerId);
    if (idx !== -1) db.tierQueue.splice(idx, 1);
  }
  delete db.tierTickets[channelId];
  saveData();

  const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
  const ch = guild && viaBotChannel(guild.id, channelId);
  if (ch) await ch.delete().catch(() => {});
  await processTierQueue();
}

// Tester atanacak kişinin başvurusunu staff'a oylatır
async function startTesterVote(guild, candidateId, presserId) {
  const g = viaBot(guild.id) || guild;
  const candidate = await viaBotMember(guild.id, candidateId);
  const presserMention = `<@${presserId}>`;

  try {
    const ch = await g.channels.create({
      name: `tester-vote-${(candidate?.user?.username || candidateId)}`.slice(0, 90),
      type: ChannelType.GuildText,
      permissionOverwrites: [
        {
          id: g.roles.everyone.id,
          deny: [PermissionFlagsBits.ViewChannel],
        },
        {
          id: TIER_STAFF_ROLE_ID,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
          ],
        },
      ],
    });

    await ch.send({
      embeds: [
        new EmbedBuilder()
          .setColor('#5865F2')
          .setDescription(`${presserMention} please post your application.`)
          .setTimestamp(),
      ],
    });

    const voteEmbed = new EmbedBuilder()
      .setColor('#FFD700')
      .setTitle('🗳️ Tester Vote')
      .setDescription(
        `<@&${TIER_STAFF_ROLE_ID}> testers, make your decision!\nShould ${candidate} become a tester?`,
      )
      .setTimestamp();

    const voteRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('tier_vote_yes')
        .setLabel('Yes')
        .setEmoji('✅')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('tier_vote_no')
        .setLabel('No')
        .setEmoji('❌')
        .setStyle(ButtonStyle.Danger),
    );

    const voteMsg = await ch.send({
      embeds: [voteEmbed],
      components: [voteRow],
    });

    db.tierVotes[ch.id] = {
      candidateId,
      presserId,
      yes: [],
      no: [],
      voteMsgId: voteMsg.id,
    };
    saveData();
  } catch (e) {
    console.error('[TIER] Vote channel error:', e.message);
  }
}

async function finishTierVote(channelId, approved, reason) {
  const v = (db.tierVotes || {})[channelId];
  const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
  const g = guild && (viaBot(guild.id) || guild);
  const ch = g?.channels.cache.get(channelId);
  if (!ch) return;

  const candidate = v ? `<@${v.candidateId}>` : 'unknown';
  const resultEmbed = new EmbedBuilder()
    .setColor(approved ? '#00FFA3' : '#FF0055')
    .setTitle(approved ? '✅ Tester Approved' : '❌ Tester Rejected')
    .setDescription(
      approved
        ? `${candidate} was **approved** as a tester!${reason ? `\n${reason}` : ''}`
        : `${candidate}'s tester application was **rejected**.${reason ? `\n${reason}` : ''}`,
    )
    .setTimestamp();

  if (v?.voteMsgId) {
    const msg = await ch.messages.fetch(v.voteMsgId).catch(() => null);
    if (msg)
      await msg
        .edit({ embeds: [resultEmbed], components: [] })
        .catch(() => {});
  }

  // Onaylandıysa adaya tester (staff) rolü ver
  if (approved && v && guild) {
    const candidateMember = await viaBotMember(guild.id, v.candidateId);
    if (candidateMember && !candidateMember.roles.cache.has(TIER_STAFF_ROLE_ID)) {
      await candidateMember.roles
        .add(TIER_STAFF_ROLE_ID, 'Tester vote approval')
        .catch((e) => console.error('[TIER] Could not assign tester role:', e.message));
    }
  }

  delete db.tierVotes[channelId];
  saveData();
  setTimeout(() => ch.delete().catch(() => {}), 10000);
}

// Susban oylamasını bitirir; onaylandıysa hedefi banlar
async function finishSusVote(channelId, approved, reason) {
  const v = (db.susVotes || {})[channelId];
  const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
  const g = guild && (viaBot(guild.id) || guild);
  const ch = g?.channels.cache.get(channelId);
  if (!ch) return;

  const target = v?.targetId ? `<@${v.targetId}>` : v?.targetName || 'unknown';
  const resultEmbed = new EmbedBuilder()
    .setColor(approved ? '#00FFA3' : '#FF0055')
    .setTitle(approved ? '🔨 Susban Approved' : '❌ Susban Rejected')
    .setDescription(
      approved
        ? `${target} was **banned**.${reason ? `\n${reason}` : ''}`
        : `${target}'s susban request was **rejected**.${reason ? `\n${reason}` : ''}`,
    )
    .setTimestamp();

  if (v?.voteMsgId) {
    const msg = await ch.messages.fetch(v.voteMsgId).catch(() => null);
    if (msg)
      await msg.edit({ embeds: [resultEmbed], components: [] }).catch(() => {});
  }

  if (approved && v?.targetId && guild) {
    const targetMember = await viaBotMember(guild.id, v.targetId).catch(() => null);
    if (targetMember) {
      await targetMember
        .ban({ reason: `Susban vote approved by staff` })
        .catch((e) => console.error('[Susban] Ban failed:', e.message));
    } else {
      const fetched = await g.members.fetch(v.targetId).catch(() => null);
      if (fetched)
        await fetched
          .ban({ reason: 'Susban vote approved by staff' })
          .catch((e) => console.error('[Susban] Ban failed:', e.message));
    }
  }

  delete db.susVotes[channelId];
  saveData();
  setTimeout(() => ch.delete().catch(() => {}), 10000);
}

async function getOrCreateTierRole(guild, tier) {
  const name = tier.toUpperCase();
  const g = viaBot(guild.id) || guild;
  const base = g.roles.cache.get(TIER_BASE_ROLE_ID);
  let role = g.roles.cache.find((r) => r.name === name);

  if (!role) {
    try {
      role = await g.roles.create({
        name,
        hoist: true,
        mentionable: false,
        position: (base?.position || 0) + 1,
        reason: `Tier role: ${name}`,
      });
    } catch (e) {
      console.error('[TIER] Role creation error:', e.message);
      return null;
    }
  } else if (base && role.position <= base.position) {
    await role.setPosition(base.position + 1).catch(() => {});
  }
  return role;
}

// Bot yeniden açıldığında tier durumunu toparlar
async function recoverTierState() {
  const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
  if (!guild) return;
  const g = viaBot(guild.id) || guild;

  for (const chId of Object.keys(db.tierTickets || {})) {
    if (!g.channels.cache.get(chId)) {
      const t = db.tierTickets[chId];
      const idx = (db.tierQueue || []).indexOf(t.testerId);
      if (idx !== -1) db.tierQueue.splice(idx, 1);
      delete db.tierTickets[chId];
    }
  }
  for (const chId of Object.keys(db.tierVotes || {})) {
    if (!g.channels.cache.get(chId)) delete db.tierVotes[chId];
  }
  saveData();
  await processTierQueue();
}

// ─────────────────────────────────────────────
//              EVENT SİSTEMİ
// ─────────────────────────────────────────────
function parseEventDuration(str) {
  const re = /(\d+)\s*([sdgh])/gi;
  const mult = { s: 3600000, d: 60000, g: 86400000, h: 604800000 };
  let total = 0,
    found = false,
    m;
  while ((m = re.exec(str))) {
    found = true;
    total += parseInt(m[1], 10) * mult[m[2].toLowerCase()];
  }
  return found ? total : null;
}

function formatEventDuration(ms) {
  const units = [
    [604800000, 'weeks'],
    [86400000, 'days'],
    [3600000, 'hours'],
    [60000, 'minutes'],
  ];
  const parts = [];
  let rest = ms;
  for (const [u, name] of units) {
    const c = Math.floor(rest / u);
    if (c > 0) {
      parts.push(`${c} ${name}`);
      rest -= c * u;
    }
  }
  return parts.join(' ') || '0 minutes';
}

let eventMenuEnsuring = false;
async function ensureEventMenu() {
  if (eventMenuEnsuring) return;
  eventMenuEnsuring = true;
  try {
    const guild = clients.find((c) => c.isReady())?.guilds.cache.first();
    if (!guild) return;
    const g = viaBot(guild.id) || guild;
    const ch = g.channels.cache.get(EVENT_CHANNEL_ID);
    if (!ch) return;

    // Buton hâlâ duruyorsa tekrar atma; eski menü varsa sil
    if (db.eventMenuMsgId) {
      try {
        const msg = await ch.messages.fetch(db.eventMenuMsgId);
        if (msg) {
          const hasToggle = msg.components.some((row) =>
            row.components.some((c) => c.customId === 'event_role_toggle'),
          );
          if (hasToggle) return;
          await msg.delete().catch(() => {});
        }
      } catch (_) {}
    }

    const toggleBtn = new ButtonBuilder()
      .setCustomId('event_role_toggle')
      .setLabel('Get / Remove Role')
      .setEmoji('🔔')
      .setStyle(ButtonStyle.Primary);

    const msg = await ch.send({
      embeds: [
        new EmbedBuilder()
          .setColor('#5865F2')
          .setTitle('🔔 Get Role')
          .setDescription('Press the button below to get or remove your **Event Notification Role**.'),
      ],
      components: [new ActionRowBuilder().addComponents(toggleBtn)],
    });
    db.eventMenuMsgId = msg.id;
    saveData();
    console.log('[EVENT] Role menu sent.');
  } catch (e) {
    console.error('[EVENT] Menu send error:', e.message);
  } finally {
    eventMenuEnsuring = false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────────────────────
//               BOT CLIENTS
// ─────────────────────────────────────────────
const clients = [];
let stateRecovered = false;

BOT_TOKENS.forEach((token, index) => {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  client.once('ready', async () => {
    console.log(`[Bot ${index + 1}] ${client.user.tag} ready.`);
    await ensureEventMenu();
    if (!stateRecovered) {
      stateRecovered = true;
      await recoverTierState();
    }
  });

  // ── Message / Level System ──────────────────
  client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;
    const primary = clients.find((c) => c.isReady());
    if (primary && primary.user.id !== client.user.id) return;

    // ── IMAGE-ONLY CHANNEL ─────────────────────
    if (message.channel.id === IMAGE_ONLY_CHANNEL_ID) {
      const hasImage =
        message.attachments.some((a) => {
          const ct = a.contentType || '';
          return ct.startsWith('image/') || ct.startsWith('video/');
        }) || message.embeds.some((e) => e.image || e.video || e.thumbnail);

      if (!hasImage) {
        await message.delete().catch(() => {});
      }
      return;
    }

    // ── APPLICATION CHANNEL (name / age / field) ──
    if (message.channel.id === APPLICATION_CHANNEL_ID) {
      const lines = message.content
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const field = (lines[2] || '').toLowerCase();
      const isValid =
        lines.length === 3 &&
        /^\d{1,3}$/.test(lines[1]) &&
        APPLICATION_FIELDS.includes(field);

      if (!isValid) {
        await message.delete().catch(() => {});
        return;
      }

      try {
        const target = await client.users.fetch(APPLICATION_DM_USER_ID);
        await target.send(
          `**New application** — <@${message.author.id}> (${message.author.tag})\n\`\`\`\n${message.content}\n\`\`\``,
        );
        await message.delete().catch(() => {});
      } catch (e) {
        console.error('[Application] DM failed:', e.message);
        const warn = await message
          .reply('Could not deliver application — please try again.')
          .catch(() => null);
        if (warn)
          setTimeout(() => warn.delete().catch(() => {}), 8000);
      }
      return;
    }

    // ── SHUTDOWN / STOP COMMAND ────────────────────────
    const shutdownCmd = message.content.trim().toLowerCase();
    if (
      ['shutdown', 'stop', 'kapat', 'durdur'].includes(shutdownCmd)
    ) {
      if (message.author.id !== SHUTDOWN_OWNER_ID) return;
      await message.delete().catch(() => {});
      saveData();
      process.exit(0);
    }

    // ── RESTART COMMAND ─────────────────────────
    const restartCmd = shutdownCmd;
    if (['restart', 'yeniden başlat', 'yenidenbaslat'].includes(restartCmd)) {
      if (message.author.id !== SHUTDOWN_OWNER_ID) return;
      await message.delete().catch(() => {});
      saveData();
      const child = spawn(process.argv[0], process.argv.slice(1), {
        cwd: __dirname,
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      process.exit(0);
    }

    // ── RANK CHECK ──────────────────────────────
    if (message.channel.id === RANK_CHECK_CHANNEL_ID) {
      const cmd = message.content.trim().toLowerCase();
      await message.delete().catch(() => {});

      if (['rank check', 'rankcheck', 'durum'].includes(cmd)) {
        const lvl = db.userLevels[message.author.id] || 0;
        const pts = db.userPoints[message.author.id] || 0;
        const nextReq = getRequiredPointsForLevel(lvl + 1);
        const bar = buildProgressBar(pts, nextReq);

        await message.author
          .send({
            embeds: [
              new EmbedBuilder()
                .setColor('#00FFA3')
                .setThumbnail(
                  message.author.displayAvatarURL({ dynamic: true }),
                )
                .setDescription(
                  `## S T A T U S\n\n` +
                    `★  **W H O**  :  ${message.author}\n` +
                    `★  **L E V E L**  :  **${lvl}**\n` +
                    `★  **P O I N T S**  :  **${pts.toFixed(1)}**\n` +
                    `★  **N E X T**  :  **${nextReq} points**\n\n` +
                    `${bar}`,
                )
                .setTimestamp(),
            ],
          })
          .catch(() => {});
      }
      return;
    }

    // ── SUS LIST: .sus <name|@user|id> ──────────
    if (
      message.channel.id === TIER_CMD_CHANNEL_ID &&
      message.content.trim().toLowerCase().startsWith('.sus')
    ) {
      if (!message.member?.roles.cache.has(TIER_STAFF_ROLE_ID)) {
        await message
          .reply({ content: '❌ You do not have permission to use this command.' })
          .catch(() => {});
        return;
      }

      const raw = message.content.trim().slice(4).trim();
      if (!raw) {
        await message
          .reply({ content: '❌ Usage: `.sus <username|@user|user id>`' })
          .catch(() => {});
        return;
      }

      db.susList = db.susList || [];
      const mention = raw.match(/<@!?(\d{17,20})>/);
      let saved = null;
      let resolvedName = null;

      if (mention) {
        saved = mention[1];
      } else if (/^\d{17,20}$/.test(raw)) {
        saved = raw;
      } else {
        const name = raw.replace(/^@/, '').toLowerCase();
        let member = message.guild.members.cache.find(
          (m) =>
            m.user.username.toLowerCase() === name ||
            m.displayName.toLowerCase() === name,
        );
        if (!member) {
          try {
            const results = await message.guild.members.search({ query: raw });
            member = results.first();
          } catch (e) {}
        }
        if (member) {
          saved = member.id;
          resolvedName = member.user.username;
        } else {
          saved = `name:${name}`;
        }
      }

      if (!db.susList.includes(saved)) db.susList.push(saved);
      saveData();
      await message
        .reply({
          content: `✅ Saved: \`${saved}\`${resolvedName ? ` (${resolvedName})` : ''} — total: ${db.susList.length}`,
        })
        .catch(() => {});
      await message.delete().catch(() => {});
      return;
    }

    // ── SUS TARGET RESOLVER (.susban / .notsus) ──
    const resolveSusTarget = async (raw) => {
      const mention = raw.match(/<@!?(\d{17,20})>/);
      if (mention) {
        const m = await message.guild.members.fetch(mention[1]).catch(() => null);
        return m ? { id: m.id, member: m, username: m.user.username } : { id: mention[1] };
      }
      if (/^\d{17,20}$/.test(raw)) {
        const m = await message.guild.members.fetch(raw).catch(() => null);
        return m ? { id: m.id, member: m, username: m.user.username } : { id: raw };
      }
      const name = raw.replace(/^@/, '').toLowerCase();
      let m = message.guild.members.cache.find(
        (mm) =>
          mm.user.username.toLowerCase() === name ||
          mm.displayName.toLowerCase() === name,
      );
      if (!m) {
        try {
          const results = await message.guild.members.search({ query: raw });
          m = results.first() || null;
        } catch (e) {}
      }
      return m
        ? { id: m.id, member: m, username: m.user.username }
        : { name: name };
    };

    const isOnSusList = (target) => {
      db.susList = db.susList || [];
      const uname = (target.username || target.name || '').toLowerCase();
      return db.susList.some((e) => {
        const s = String(e).toLowerCase();
        return (
          (target.id && s === target.id) ||
          (uname && (s === uname || s === `name:${uname}`))
        );
      });
    };

    const removeFromSusList = (target) => {
      db.susList = db.susList || [];
      const uname = (target.username || target.name || '').toLowerCase();
      const before = db.susList.length;
      db.susList = db.susList.filter((e) => {
        const s = String(e).toLowerCase();
        return !(
          (target.id && s === target.id) ||
          (uname && (s === uname || s === `name:${uname}`))
        );
      });
      return before - db.susList.length;
    };

    // ── SUSBAN: .susban <name|@user|id> ─────────
    if (
      message.channel.id === TIER_CMD_CHANNEL_ID &&
      message.content.trim().toLowerCase().startsWith('.susban')
    ) {
      const isExempt = message.member?.roles.cache.has(SUS_EXEMPT_ROLE_ID);
      const isStaff = message.member?.roles.cache.has(TIER_STAFF_ROLE_ID);
      if (!isExempt && !isStaff) {
        await message
          .reply({ content: '❌ You do not have permission to use this command.' })
          .catch(() => {});
        return;
      }

      const raw = message.content.trim().slice(7).trim();
      if (!raw) {
        await message
          .reply({ content: '❌ Usage: `.susban <username|@user|user id>`' })
          .catch(() => {});
        return;
      }

      const target = await resolveSusTarget(raw);
      if (!target.id && !target.name) {
        await message.reply('❌ Could not resolve target.').catch(() => {});
        return;
      }
      if (!isOnSusList(target)) {
        await message
          .reply({ content: '❌ That user is not on the sus list.' })
          .catch(() => {});
        await message.delete().catch(() => {});
        return;
      }

      if (isExempt) {
        if (target.member) {
          await target.member
            .ban({ reason: `Susban by ${message.author.tag}` })
            .then(() =>
              message
                .reply({ content: `🔨 <@${target.id}> has been banned.` })
                .catch(() => {}),
            )
            .catch((e) =>
              message
                .reply({ content: `❌ Ban failed: ${e.message}` })
                .catch(() => {}),
            );
        } else {
          await message
            .reply({ content: '❌ User not found in server (cannot ban).' })
            .catch(() => {});
        }
        await message.delete().catch(() => {});
        return;
      }

      // Staff → oylama başlat
      const guild = message.guild;
      const g = viaBot(guild.id) || guild;
      try {
        const ch = await g.channels.create({
          name: `susban-${(target.username || target.name || target.id)}`.slice(0, 90),
          type: ChannelType.GuildText,
          permissionOverwrites: [
            {
              id: g.roles.everyone.id,
              deny: [PermissionFlagsBits.ViewChannel],
            },
            {
              id: TIER_STAFF_ROLE_ID,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ReadMessageHistory,
              ],
            },
          ],
        });
        const targetMention = target.id ? `<@${target.id}>` : `\`${target.name}\``;
        await ch.send(
          `<@&${TIER_STAFF_ROLE_ID}> — a susban vote was opened by <@${message.author.id}>.`,
        );
        const voteEmbed = new EmbedBuilder()
          .setColor('#FF0055')
          .setTitle('🗳️ Susban Vote')
          .setDescription(
            `<@&${TIER_STAFF_ROLE_ID}> testers, make your decision!\nShould ${targetMention} be banned?`,
          )
          .setTimestamp();
        const voteRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('sus_vote_yes').setLabel('Yes').setEmoji('✅').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId('sus_vote_no').setLabel('No').setEmoji('❌').setStyle(ButtonStyle.Danger),
        );
        const voteMsg = await ch.send({ embeds: [voteEmbed], components: [voteRow] });
        db.susVotes = db.susVotes || {};
        db.susVotes[ch.id] = {
          targetId: target.id || null,
          targetName: target.username || target.name || null,
          presserId: message.author.id,
          yes: [],
          no: [],
          voteMsgId: voteMsg.id,
        };
        saveData();
        await message
          .reply({ content: `🗳️ Susban vote started in <#${ch.id}>.` })
          .catch(() => {});
      } catch (e) {
        console.error('[Susban] Vote channel error:', e.message);
        await message.reply('❌ Could not open vote channel.').catch(() => {});
      }
      await message.delete().catch(() => {});
      return;
    }

    // ── NOTSUS: .notsus <name|@user|id> ─────────
    if (
      message.channel.id === TIER_CMD_CHANNEL_ID &&
      message.content.trim().toLowerCase().startsWith('.notsus')
    ) {
      if (!message.member?.roles.cache.has(TIER_STAFF_ROLE_ID)) {
        await message
          .reply({ content: '❌ You do not have permission to use this command.' })
          .catch(() => {});
        return;
      }
      const raw = message.content.trim().slice(7).trim();
      if (!raw) {
        await message
          .reply({ content: '❌ Usage: `.notsus <username|@user|user id>`' })
          .catch(() => {});
        return;
      }
      const target = await resolveSusTarget(raw);
      if (!target.id && !target.name) {
        await message.reply('❌ Could not resolve target.').catch(() => {});
        return;
      }
      const removed = removeFromSusList(target);
      saveData();
      await message
        .reply({
          content:
            removed > 0
              ? `✅ Removed \`${target.id || target.name}\` from sus list (${removed} entr${removed > 1 ? 'ies' : 'y'}).`
              : `⚠️ \`${target.id || target.name}\` was not on the sus list.`,
        })
        .catch(() => {});
      await message.delete().catch(() => {});
      return;
    }

    // ── TIER: TEST BAŞLAT ───────────────────────
    if (
      message.channel.id === TIER_CMD_CHANNEL_ID &&
      ['test başlat', 'test start', 'start test'].includes(
        message.content.trim().toLowerCase(),
      )
    ) {
      if (message.member?.roles.cache.has(TIER_STAFF_ROLE_ID)) {
        db.tierPanel = db.tierPanel || { msgId: null, starters: [] };
        if (!db.tierPanel.starters.includes(message.author.id))
          db.tierPanel.starters.push(message.author.id);
        db.tierPanel.starters = db.tierPanel.starters.slice(-3);
        await syncTierPanel(message.guild.id);
        await message.delete().catch(() => {});
      }
      return;
    }

    // ── TIER: TEST KAPAT ───────────────────────
    if (
      message.channel.id === TIER_CMD_CHANNEL_ID &&
      ['test kapat', 'test stop', 'stop test'].includes(
        message.content.trim().toLowerCase(),
      )
    ) {
      if (message.member?.roles.cache.has(TIER_STAFF_ROLE_ID)) {
        db.tierPanel = db.tierPanel || { msgId: null, starters: [] };
        const before = db.tierPanel.starters.length;
        db.tierPanel.starters = db.tierPanel.starters.filter(
          (id) => id !== message.author.id,
        );
        const inPanel = db.tierPanel.starters.length !== before;

        // Kuyrukta veya açık ticket'ta varsa oradan da çıkar
        const qBefore = (db.tierQueue || []).length;
        db.tierQueue = (db.tierQueue || []).filter(
          (id) => id !== message.author.id,
        );
        const inQueue = db.tierQueue.length !== qBefore;
        const ticketEntry = Object.entries(db.tierTickets || {}).find(
          ([, t]) => t.testerId === message.author.id,
        );

        if (!inPanel && !inQueue && !ticketEntry) {
          await message
            .reply({ content: '❌ You do not have an open test.' })
            .catch(() => {});
        } else {
          if (ticketEntry) await closeTierTicket(ticketEntry[0]);
          await syncTierPanel(message.guild.id);
          saveData();
          await message.delete().catch(() => {});
        }
      }
      return;
    }

    // ── EVENT: ROL AL / ETKİNLİK BAŞLAT ─────────
    if (message.channel.id === EVENT_CHANNEL_ID) {
      const raw = message.content.trim();
      const low = raw.toLocaleLowerCase('tr');
      const cmdMatch = low.match(
        /^(?:(şartlı|conditional)\s+)?event\s+(başlat|start)(?:\s+(şartlı|conditional))?\s+/,
      );
      if (cmdMatch) {
        const isSartli = !!(cmdMatch[1] || cmdMatch[3]);
        if (!message.member?.roles.cache.has(EVENT_CMD_ROLE_ID)) {
          await message
            .reply({ content: '❌ You do not have permission to use this command.' })
            .catch(() => {});
          return;
        }

        const rest = raw.slice(cmdMatch[0].length).trim();
        const parts = rest.split(/\s+/).filter(Boolean);
        const sureTok = parts[0] || '';
        const ms = parseEventDuration(sureTok);

        let odul = '';
        let sart = '';
        if (isSartli) {
          odul = parts[1] || '';
          sart = parts.slice(2).join(' ');
        } else {
          odul = parts.slice(1).join(' ');
        }

        if (!ms || !odul) {
          await message
            .reply({
              content:
                '❌ Invalid format. Example: `event start 1h prize text` — Duration: 1s=hour, 1d=minute, 1g=day, 1h=week',
            })
            .catch(() => {});
          return;
        }

        const evEmbed = new EmbedBuilder()
          .setColor('#5865F2')
          .setTitle('🎉 Event Started!')
          .setDescription(
            `<@&${EVENT_ROLE_ID}>\n\n` +
              `**Duration:** ${formatEventDuration(ms)}\n` +
              `**Prize:** ${odul}` +
              (sart ? `\n**Condition:** ${sart}` : ''),
          )
          .setTimestamp();

        const joinRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('event_join')
            .setLabel('Join')
            .setEmoji('✅')
            .setStyle(ButtonStyle.Success),
        );

        const sent = await message.channel
          .send({ embeds: [evEmbed], components: [joinRow] })
          .catch(() => null);
        if (sent) {
          db.activeEvents = db.activeEvents || {};
          db.eventJoiners = db.eventJoiners || {};
          db.activeEvents[sent.id] = { end: Date.now() + ms };
          db.eventJoiners[sent.id] = [];
          saveData();
        }
        await message.delete().catch(() => {});
        return;
      }

      // ── EVENT KAPAT ──────────────────────────
      if (['event kapat', 'event stop'].includes(low)) {
        if (!message.member?.roles.cache.has(EVENT_CMD_ROLE_ID)) {
          await message
            .reply({ content: '❌ You do not have permission to use this command.' })
            .catch(() => {});
          return;
        }

        // En son açılmış, süresi dolmamış etkinliği bul
        const now = Date.now();
        const active = Object.entries(db.activeEvents || {})
          .filter(([, e]) => e.end > now)
          .sort((a, b) => b[1].end - a[1].end);

        if (!active.length) {
          await message
            .reply({ content: '❌ There is no active event right now.' })
            .catch(() => {});
          return;
        }

        const [evMsgId] = active[0];
        try {
          const evMsg = await message.channel.messages.fetch(evMsgId);
          await evMsg.delete();
        } catch (_) {}
        delete db.activeEvents[evMsgId];
        delete db.eventJoiners[evMsgId];
        saveData();

        await message.channel
          .send({
            embeds: [
              new EmbedBuilder()
                .setColor('#FF0055')
                .setDescription('❌ **Event ended.**'),
            ],
          })
          .catch(() => {});
        await message.delete().catch(() => {});
        return;
      }

      // Menü yoksa kontrol et (kanalda yazı yazıldığı için)
      ensureEventMenu();
    }

    // ── POINT CALCULATION ───────────────────────
    const userId = message.author.id;
    const currentText = message.content;
    const lastText = db.userLastMessages[userId];
    if (lastText === currentText) return;

    let pts = 0;
    if (lastText) {
      const sim = Math.round(getSimilarity(currentText, lastText) * 10) / 10;
      if (sim >= 0.5) pts += 0.5;
    }
    if (!currentText.includes(' ')) pts += 0.5;
    pts += currentText.trim().split(/\s+/).filter(Boolean).length * 2;

    db.userLastMessages[userId] = currentText;
    db.userPoints[userId] = (db.userPoints[userId] || 0) + pts;

    // ── LEVEL UP CHECK ──────────────────────────
    let lvl = db.userLevels[userId] || 0;
    const req = getRequiredPointsForLevel(lvl + 1);
    if (db.userPoints[userId] >= req) {
      lvl++;
      db.userLevels[userId] = lvl;

      // Create or fetch level role — routed through a random bot
      const role = await getOrCreateLevelRole(message.guild, lvl);
      if (role) {
        const rndMember = await viaBotMember(message.guild.id, message.author.id);
        if (rndMember) {
          // Remove previous level roles from member so they only keep the current level role
          const oldRoleIds = Object.values(db.levelRoles).filter(id => id !== role.id);
          const memberOldRoles = rndMember.roles.cache.filter(
            r => oldRoleIds.includes(r.id) || (r.name.includes('LEVEL') && r.name.includes('🜲') && r.id !== role.id)
          );
          if (memberOldRoles.size > 0) {
            await rndMember.roles.remove(memberOldRoles).catch(() => {});
          }
          await rndMember.roles.add(role).catch(() => {});
        }
      }

      // Send level-up message via a random bot's channel reference
      const lvlCh = viaBotChannel(message.guild.id, LEVEL_UP_CHANNEL_ID);
      if (lvlCh) {
        lvlCh.send({
          embeds: [
            new EmbedBuilder()
              .setColor('#FFD700')
              .setThumbnail(message.author.displayAvatarURL({ dynamic: true }))
              .setDescription(
                `## L E V E L   U P\n\n` +
                `★  **W H O**  :  ${message.author}\n` +
                `★  **L E V E L**  :  **${lvl}**`,
              )
              .setTimestamp(),
          ],
        }).catch(() => {});
      }
    }
    saveData();
  });

  // ── VOICE GUARD: move unregistered users out of tier voice ──
  client.on('voiceStateUpdate', async (oldState, newState) => {
    const primary = clients.find((c) => c.isReady());
    if (primary && primary.user.id !== client.user.id) return;
    if (
      oldState.channelId !== VOICE_GUARD_CHANNEL_ID &&
      newState.channelId !== VOICE_GUARD_CHANNEL_ID
    )
      return;

    noteGuardActivity();
    if (
      oldState.channelId ||
      newState.channelId !== VOICE_GUARD_CHANNEL_ID
    )
      return;

    const member = newState.member;
    if (!member || isGuardExempt(member) || isOnSusList(member)) return;
    await moveGuardMember(member, newState.guild);
  });

  // ── TIER / EVENT Interaction Handler ─────────
  client.on('interactionCreate', async (interaction) => {
    if (!interaction.guild) return;
    const cid = interaction.customId || '';
    if (
      !cid.startsWith('tier_') &&
      !cid.startsWith('event_') &&
      !cid.startsWith('sus_vote')
    )
      return;

    // ── Sıraya katıl (tier panel butonu) ─────────
    if (cid === 'tier_queue_join' && interaction.isButton()) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const uid = interaction.user.id;
      const tickets = db.tierTickets || {};
      const busy = Object.values(tickets).some((t) => t.testerId === uid);
      if (busy)
        return interaction.editReply('❌ You already have an open test ticket.');
      if ((db.tierQueue || []).includes(uid))
        return interaction.editReply('⏳ You are already in the queue.');

      db.tierQueue = db.tierQueue || [];
      db.tierQueue.push(uid);
      saveData();
      await processTierQueue();
      return interaction.editReply(
        `✅ You joined the queue! Your position: **${db.tierQueue.indexOf(uid) + 1}**`,
      );
    }

    // ── Event rol butonu (aç/kapat) ─────────────
    if (cid === 'event_role_toggle' && interaction.isButton()) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      try {
        if (interaction.member.roles.cache.has(EVENT_ROLE_ID)) {
          await interaction.member.roles.remove(EVENT_ROLE_ID);
          return interaction.editReply('🔕 **Event Notification Role** removed.');
        }
        await interaction.member.roles.add(EVENT_ROLE_ID);
        return interaction.editReply('✅ **Event Notification Role** added to you!');
      } catch (e) {
        return interaction.editReply(
          '❌ Could not change role. The bot\'s role must be high enough.',
        );
      }
    }

    // ── Event katıl butonu ───────────────────────
    if (cid === 'event_join' && interaction.isButton()) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const ev = (db.activeEvents || {})[interaction.message.id];
      if (!ev || Date.now() > ev.end)
        return interaction.editReply('⏰ This event has ended.');
      db.eventJoiners = db.eventJoiners || {};
      const list = db.eventJoiners[interaction.message.id] || [];
      if (list.includes(interaction.user.id))
        return interaction.editReply('✅ You already joined!');
      list.push(interaction.user.id);
      db.eventJoiners[interaction.message.id] = list;
      saveData();
      return interaction.editReply(
        `✅ You joined the event! Total participants: **${list.length}**`,
      );
    }

    // ── Ticket butonları (sadece staff) ──────────
    if (
      ['tier_close', 'tier_tester', 'tier_rank'].includes(cid) &&
      interaction.isButton()
    ) {
      const t = (db.tierTickets || {})[interaction.channelId];
      if (!t)
        return reply(interaction, '#FF0055', '❌ Ticket not found.');
      if (!isTierStaff(interaction.member))
        return reply(interaction, '#FF0055', '❌ You cannot use this button.');

      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

      if (cid === 'tier_close') {
        await interaction.editReply('✅ Closing ticket...');
        await closeTierTicket(interaction.channelId);
        return;
      }

      if (cid === 'tier_tester') {
        const candidateId = t.testerId;
        const presserId = interaction.user.id;
        await interaction.editReply('🗳️ Starting tester vote...');
        await closeTierTicket(interaction.channelId);
        await startTesterVote(interaction.guild, candidateId, presserId);
        return;
      }

      // tier_rank → tier seçim menüsü
      const row = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('tier_rank_pick')
          .setPlaceholder('Select the tier to assign...')
          .addOptions(
            TIER_TIERS.map((tier) => ({
              label: tier.toUpperCase(),
              value: tier,
            })),
          ),
      );
      return interaction.editReply({
        content: `🎖️ Which tier should be assigned to <@${t.testerId}>?`,
        components: [row],
      });
    }

    // ── Tier seçim menüsü (sadece staff) ─────────
    if (cid === 'tier_rank_pick' && interaction.isStringSelectMenu()) {
      const t = (db.tierTickets || {})[interaction.channelId];
      if (!t)
        return reply(interaction, '#FF0055', '❌ Ticket not found.');
      if (!isTierStaff(interaction.member))
        return reply(interaction, '#FF0055', '❌ You cannot use this menu.');

      const tier = interaction.values[0];
      if (!TIER_TIERS.includes(tier))
        return reply(interaction, '#FF0055', '❌ Invalid tier.');

      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

      const target = await viaBotMember(
        interaction.guild.id,
        t.testerId,
      );
      if (!target)
        return interaction.editReply('❌ User not found.');

      const role = await getOrCreateTierRole(interaction.guild, tier);
      if (!role)
        return interaction.editReply('❌ Could not create role.');

      // Diğer tier rollerini kaldır
      const tierNames = new Set(TIER_TIERS.map((x) => x.toUpperCase()));
      const toRemove = target.roles.cache.filter(
        (r) => tierNames.has(r.name.toUpperCase()) && r.id !== role.id,
      );
      if (toRemove.size > 0)
        await target.roles.remove(toRemove).catch(() => {});
      await target.roles.add(role).catch(() => {});

      // Log kanalına yaz
      const logCh = viaBotChannel(interaction.guild.id, TIER_LOG_CHANNEL_ID);
      if (logCh) {
        await logCh
          .send(`🎖️ ${target} got **${tier.toUpperCase()}** in cpvp`)
          .catch(() => {});
      }

      await interaction.editReply(
        `✅ **${tier.toUpperCase()}** role assigned to ${target}. Closing ticket...`,
      );
      setTimeout(() => closeTierTicket(interaction.channelId), 1500);
      return;
    }

    // ── Tester oylama butonları (sadece staff) ───
    if (
      ['tier_vote_yes', 'tier_vote_no'].includes(cid) &&
      interaction.isButton()
    ) {
      const v = (db.tierVotes || {})[interaction.channelId];
      if (!v)
        return reply(interaction, '#FF0055', '❌ Vote not found.');
      if (!isTierStaff(interaction.member))
        return reply(interaction, '#FF0055', '❌ You cannot participate in this vote.');

      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const uid = interaction.user.id;
      if (v.yes.includes(uid) || v.no.includes(uid))
        return interaction.editReply('⚠️ You already voted.');

      if (cid === 'tier_vote_yes') v.yes.push(uid);
      else v.no.push(uid);
      saveData();

      // Çoğunluk kontrolü
      await interaction.guild.members.fetch().catch(() => {});
      const staffCount = interaction.guild.members.cache.filter((m) =>
        m.roles.cache.has(TIER_STAFF_ROLE_ID),
      ).size;
      const total = Math.max(staffCount, 1);
      const needed = Math.floor(total / 2) + 1;
      const voted = new Set([...v.yes, ...v.no]);

      if (v.yes.length >= needed) {
        await interaction.editReply('✅ Your vote has been recorded.');
        return finishTierVote(interaction.channelId, true);
      }
      if (v.yes.length + (total - voted.size) < needed) {
        await interaction.editReply('✅ Your vote has been recorded.');
        return finishTierVote(
          interaction.channelId,
          false,
          'Not enough yes votes were collected.',
        );
      }
      return interaction.editReply('✅ Your vote has been recorded.');
    }

    // ── Susban oylama butonları (sadece staff) ───
    if (
      ['sus_vote_yes', 'sus_vote_no'].includes(cid) &&
      interaction.isButton()
    ) {
      const v = (db.susVotes || {})[interaction.channelId];
      if (!v)
        return reply(interaction, '#FF0055', '❌ Vote not found.');
      if (!isTierStaff(interaction.member))
        return reply(interaction, '#FF0055', '❌ You cannot participate in this vote.');

      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
      const uid = interaction.user.id;
      if (v.yes.includes(uid) || v.no.includes(uid))
        return interaction.editReply('⚠️ You already voted.');

      if (cid === 'sus_vote_yes') v.yes.push(uid);
      else v.no.push(uid);
      saveData();

      await interaction.guild.members.fetch().catch(() => {});
      const staffCount = interaction.guild.members.cache.filter((m) =>
        m.roles.cache.has(TIER_STAFF_ROLE_ID),
      ).size;
      const total = Math.max(staffCount, 1);
      const needed = Math.floor(total / 2) + 1;
      const voted = new Set([...v.yes, ...v.no]);

      if (v.yes.length >= needed) {
        await interaction.editReply('✅ Your vote has been recorded.');
        return finishSusVote(interaction.channelId, true);
      }
      if (v.yes.length + (total - voted.size) < needed) {
        await interaction.editReply('✅ Your vote has been recorded.');
        return finishSusVote(
          interaction.channelId,
          false,
          'Not enough yes votes were collected.',
        );
      }
      return interaction.editReply('✅ Your vote has been recorded.');
    }
  });

  client.login(token).catch((err) => {
    console.error(`[Bot ${index + 1}] login failed:`, err.message);
  });
  clients.push(client);
});

// ─────────────────────────────────────────────
//         STAT BOTS LOOP (voice + channel names)
// ─────────────────────────────────────────────
async function updateBots() {
  const ready = clients.filter((c) => c.isReady());
  if (!ready.length) return;

  const guild = ready[0].guilds.cache.first();
  if (!guild) return;

  // Üye listesi rate limit'e takılırsa isimlendirme yine de çalışsın
  try {
    await guild.members.fetch();
  } catch (e) {
    console.error('[Loop] Could not fetch member list:', e.message);
  }

  try {
    const humanMembers = guild.members.cache.filter(m => !m.user.bot);
    const total = humanMembers.size;

    // Only count as online if presence explicitly says online/idle/dnd
    // Members with no presence in cache are treated as offline
    const active = humanMembers.filter(
      m => m.presence && ['online', 'idle', 'dnd'].includes(m.presence.status),
    ).size;
    const inactive = total - active;

    // Her kanala sabit isim: kanal1=TOTAL, kanal2=ONLINE, kanal3=OFFLINE
    // (shuffle kaldırıldı — birden fazla süreç çakışırsa duplike isim oluşuyordu)
    const channelIds = VOICE_CHANNEL_IDS;
    const names = [
      `๑ Ƭ Ω Ƭ Λ L ${total}`,
      `๑ Ω N L I N Σ  ${active}`,
      `๑ Ω F F L I N Σ  ${inactive}`,
    ];

    // Her bot kendi kanalına tek seferlik girer; zaten bağlıysa dokunma
    ready.forEach((c, i) => {
      const g = c.guilds.cache.get(guild.id);
      const ch = g?.channels.cache.get(channelIds[i % channelIds.length]);
      if (!ch) return;
      const group = `grp_${c.user.id}`;
      const existing = getVoiceConnection(g.id, group);
      if (existing && existing.joinConfig.channelId === ch.id) return;
      existing?.destroy();
      joinVoiceChannel({
        channelId: ch.id,
        guildId: g.id,
        adapterCreator: g.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: true,
        group,
      });
    });

    // Rename the voice channels bots joined (not the bots themselves)
    for (let i = 0; i < Math.min(channelIds.length, names.length); i++) {
      const client = ready[i % ready.length];
      const g = client.guilds.cache.get(guild.id);
      const ch = g?.channels.cache.get(channelIds[i]);
      if (!ch || ch.name === names[i]) continue;
      await ch
        .setName(names[i])
        .catch((err) => console.error(`[Channel Name] ${err.message}`));
      await sleep(500); // rate limit koruması
    }

    console.log('[Loop] Voice + channel names updated.');
    await ensureEventMenu();
  } catch (e) {
    console.error('[Loop] Error:', e.message);
  }
}

setTimeout(() => {
  updateBots();
  setInterval(updateBots, INTERVAL_MS);
}, 10000);
