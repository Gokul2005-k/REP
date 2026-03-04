/* eslint-disable no-console */
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const http = require("http");
const socketIO = require("socket.io");
const cron = require("node-cron");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
  cors: { origin: "http://localhost:3000", credentials: true },
});

app.use(express.json());
app.use(cookieParser());
app.use(cors({ origin: "http://localhost:3000", credentials: true }));

const users = [];
const groups = [];
const messages = [];
const activeUsers = {};

const nowMs = () => Date.now().toString();
const toId = (v) => (v === null || v === undefined ? "" : String(v));
const isGroupAdmin = (group, uid) =>
  !!group &&
  Array.isArray(group.admins) &&
  group.admins.map(toId).includes(toId(uid));

const serializeMessage = (m) => {
  const x = { ...m };
  if (x.seenBy instanceof Set) x.seenBy = Array.from(x.seenBy);
  if (x.deliveredTo instanceof Set) x.deliveredTo = Array.from(x.deliveredTo);
  return x;
};

// ----- AUTH -----
app.post("/api/auth/signup", async (req, res) => {
  try {
    const { username, email, password } = req.body || {};
    if (!username || !email || !password)
      return res.status(400).json({ message: "All fields are required" });
    if (users.find((u) => u.email === email || u.username === username))
      return res.status(400).json({ message: "User already exists" });
    const hashed = await bcrypt.hash(password, 10);
    users.push({
      id: nowMs(),
      username,
      email,
      password: hashed,
      createdAt: new Date(),
    });
    return res.status(201).json({ message: "User created successfully" });
  } catch {
    return res.status(500).json({ message: "Server error" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const user = users.find((u) => u.email === email);
    if (!user) return res.status(400).json({ message: "Invalid credentials" });
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(400).json({ message: "Invalid credentials" });
    const token = jwt.sign({ userId: user.id }, "chatchrono-secret", {
      expiresIn: "24h",
    });
    res.cookie("token", token, { httpOnly: true, maxAge: 86400000 });
    return res.json({
      message: "Login successful",
      user: { id: user.id, username: user.username, email: user.email },
    });
  } catch {
    return res.status(500).json({ message: "Server error" });
  }
});

app.get("/api/auth/users", (_req, res) =>
  res.json(
    users.map((u) => ({ _id: u.id, username: u.username, email: u.email }))
  )
);

// ----- GROUP ROUTES -----
app.post("/api/groups", (req, res) => {
  const { name, members, createdBy } = req.body || {};
  if (!name || !Array.isArray(members) || !createdBy)
    return res.status(400).json({ message: "Invalid payload" });
  const unique = Array.from(new Set([createdBy, ...members.filter(Boolean)]));
  const group = {
    id: nowMs(),
    name,
    members: unique,
    admins: [createdBy],
    createdBy,
    createdAt: new Date(),
  };
  groups.push(group);
  res.status(201).json(group);
});

app.get("/api/groups/:userId", (req, res) => {
  const list = groups.filter((g) => g.members.includes(req.params.userId));
  res.json(list);
});

app.post("/api/groups/:groupId/members", (req, res) => {
  const { groupId } = req.params;
  const { members, requesterId } = req.body || {};
  const group = groups.find((g) => g.id === groupId);
  if (!group) return res.status(404).json({ message: "Group not found" });
  if (!isGroupAdmin(group, requesterId))
    return res.status(403).json({ message: "Only admins can add members" });
  if (!Array.isArray(members))
    return res.status(400).json({ message: "Members must be array" });
  const set = new Set(group.members);
  members.filter(Boolean).forEach((m) => set.add(m));
  group.members = Array.from(set);
  res.json(group);
});

app.post("/api/groups/:groupId/admins", (req, res) => {
  const { groupId } = req.params;
  const { requesterId, targetId, action } = req.body || {};
  const group = groups.find((g) => g.id === groupId);
  if (!group) return res.status(404).json({ message: "Group not found" });
  if (!isGroupAdmin(group, requesterId))
    return res.status(403).json({ message: "Only admins can change admins" });
  if (!group.members.includes(targetId))
    return res.status(400).json({ message: "Target is not a member" });

  const adminsSet = new Set(group.admins || []);
  if (action === "promote") adminsSet.add(targetId);
  else if (action === "demote") {
    if (targetId === group.createdBy)
      return res.status(400).json({ message: "Creator cannot be demoted" });
    adminsSet.delete(targetId);
  } else return res.status(400).json({ message: "Unknown action" });

  group.admins = Array.from(adminsSet);
  res.json(group);
});

// ----- MESSAGE ROUTES -----
app.post("/api/messages/send", (req, res) => {
  try {
    const {
      id,
      type,
      sender,
      recipient,
      groupId,
      content,
      isScheduled,
      scheduledTime,
      recurrence,
      timestamp,
      clientId,
    } = req.body || {};

    const senderId = toId(sender);
    const recipientId = toId(recipient);
    const normalizedGroupId = toId(groupId);

    if (!type || !senderId || !content)
      return res.status(400).json({ message: "Missing required fields" });
    if (type === "direct" && !recipientId)
      return res.status(400).json({ message: "Recipient required" });
    if (type === "group" && !normalizedGroupId)
      return res.status(400).json({ message: "GroupId required" });
    if (isScheduled) {
      if (!scheduledTime)
        return res.status(400).json({ message: "Scheduled time required" });
      const schedTime = new Date(scheduledTime);
      if (schedTime.getTime() <= Date.now())
        return res
          .status(400)
          .json({ message: "Scheduled time must be in the future." });
    }
    const messageId = isScheduled ? nowMs() : id || nowMs();
    const base = {
      id: String(messageId),
      clientId: clientId || null,
      type,
      sender: senderId,
      recipient: type === "direct" ? recipientId : null,
      groupId: type === "group" ? normalizedGroupId : null,
      content: String(content),
      isScheduled: !!isScheduled,
      scheduledTime: isScheduled ? scheduledTime : null,
      recurrence: isScheduled ? recurrence || "none" : "none",
      sent: !isScheduled,
      timestamp: timestamp ? new Date(timestamp) : new Date(),
    };
    const msg =
      type === "group"
        ? {
            ...base,
            seenBy: new Set([senderId]),
            deliveredTo: new Set([senderId]),
          }
        : base;

    messages.push(msg);

    if (!msg.isScheduled) {
      const packet = {
        id: msg.id,
        clientId: msg.clientId || null,
        type: msg.type,
        sender: msg.sender,
        recipient: msg.recipient,
        groupId: msg.groupId,
        content: msg.content,
        timestamp: msg.timestamp,
        sent: true,
      };
      if (type === "direct") {
        const r = activeUsers[toId(msg.recipient)],
          s = activeUsers[toId(msg.sender)];
        if (r) io.to(r).emit("receive-message", packet);
        if (s) io.to(s).emit("receive-message", packet);
      } else {
        const group = groups.find((g) => toId(g.id) === toId(msg.groupId));
        if (group) {
          group.members.forEach((uid) => {
            const sock = activeUsers[toId(uid)];
            if (sock) io.to(sock).emit("receive-message", packet);
          });
          msg.deliveredTo = new Set(group.members.map(toId));
        }
      }
      msg.sent = true;
    }
    res
      .status(201)
      .json({ message: "Message sent/scheduled", data: serializeMessage(msg) });
  } catch {
    res.status(500).json({ message: "Server error" });
  }
});

app.get("/api/messages/conversation/:userA/:userB", (req, res) => {
  const userA = toId(req.params.userA);
  const userB = toId(req.params.userB);
  const list = messages
    .filter(
      (m) =>
        m.type === "direct" &&
        ((toId(m.sender) === userA && toId(m.recipient) === userB) ||
          (toId(m.sender) === userB && toId(m.recipient) === userA))
    )
    .map(serializeMessage)
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  res.json(list);
});

app.get("/api/messages/group/:groupId", (req, res) => {
  const groupId = toId(req.params.groupId);
  const group = groups.find((g) => toId(g.id) === groupId);
  if (!group) return res.status(404).json({ message: "Group not found" });

  const list = messages
    .filter((m) => m.type === "group" && toId(m.groupId) === groupId)
    .map(serializeMessage)
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  res.json(list);
});

app.post("/api/messages/:messageId/seen", (req, res) => {
  const { messageId } = req.params;
  const userId = toId(req.body?.userId);
  if (!userId) return res.status(400).json({ message: "userId is required" });

  const msg = messages.find((m) => toId(m.id) === toId(messageId));
  if (!msg) return res.status(404).json({ message: "Message not found" });
  if (msg.type !== "group")
    return res.status(400).json({ message: "Seen only for group messages" });

  const group = groups.find((g) => toId(g.id) === toId(msg.groupId));
  if (!group) return res.status(404).json({ message: "Group not found" });
  if (!group.members.map(toId).includes(userId))
    return res.status(403).json({ message: "User is not a group member" });

  msg.seenBy = msg.seenBy instanceof Set ? msg.seenBy : new Set(msg.seenBy || []);
  msg.deliveredTo =
    msg.deliveredTo instanceof Set
      ? msg.deliveredTo
      : new Set(msg.deliveredTo || []);
  msg.seenBy.add(userId);
  msg.deliveredTo.add(userId);

  res.json({ ok: true, data: serializeMessage(msg) });
});

// --- Message Info (Group Only) ---
app.get("/api/messages/:messageId/info", (req, res) => {
  const { messageId } = req.params;
  const msg = messages.find((m) => toId(m.id) === toId(messageId));
  if (!msg) return res.status(404).json({ message: "Message not found" });
  if (msg.type !== "group")
    return res
      .status(400)
      .json({ message: "Message info only for group messages" });

  const group = groups.find((g) => toId(g.id) === toId(msg.groupId));
  if (!group) return res.status(404).json({ message: "Group not found" });
  const members = group.members.filter(Boolean);
  const seen = Array.from(msg.seenBy || new Set()).filter((uid) =>
    members.map(toId).includes(toId(uid))
  );
  const notSeen = members.filter(
    (uid) => !seen.map(toId).includes(toId(uid))
  );
  const label = (uid) =>
    users.find((u) => toId(u.id) === toId(uid))?.username || uid;

  res.json({
    messageId: msg.id,
    groupId: msg.groupId,
    seenUsers: seen.map(label),
    notSeenUsers: notSeen.map(label),
    admins: group.admins || [],
  });
});

// --- Delete Message with broadcast ---
app.delete("/api/messages/:messageId", (req, res) => {
  const { messageId } = req.params;
  const { requesterId } = req.body || {};

  const idx = messages.findIndex((m) => toId(m.id) === toId(messageId));
  if (idx === -1) return res.status(404).json({ message: "Message not found" });

  const msg = messages[idx];

  if (msg.type === "direct") {
    if (toId(msg.sender) !== toId(requesterId)) {
      return res
        .status(403)
        .json({ message: "Not allowed to delete this message" });
    }
    messages.splice(idx, 1);
    const usersToNotify = [msg.sender, msg.recipient];
    usersToNotify.forEach((uid) => {
      const sock = activeUsers[uid];
      if (sock)
        io.to(sock).emit("message-deleted", { messageId: String(messageId) });
    });
    return res.json({ ok: true });
  } else if (msg.type === "group") {
    const group = groups.find((g) => toId(g.id) === toId(msg.groupId));
    if (!group) return res.status(404).json({ message: "Group not found" });
    const allowed =
      (group.admins || []).map(toId).includes(toId(requesterId)) ||
      toId(msg.sender) === toId(requesterId);
    if (!allowed)
      return res
        .status(403)
        .json({ message: "Not allowed to delete this message" });

    messages.splice(idx, 1);
    group.members.forEach((uid) => {
      const sock = activeUsers[uid];
      if (sock)
        io.to(sock).emit("message-deleted", { messageId: String(messageId) });
    });
    return res.json({ ok: true });
  } else {
    return res.status(400).json({ message: "Unknown message type" });
  }
});

// --- Send Reminder (Nudge) to Unseen Group Members ---
app.post("/api/messages/:messageId/nudge", (req, res) => {
  const { messageId } = req.params;
  const { senderId } = req.body || {};

  const msg = messages.find((m) => toId(m.id) === toId(messageId));
  if (!msg) return res.status(404).json({ message: "Message not found" });
  if (msg.type !== "group")
    return res.status(400).json({ message: "Nudge only for group messages" });

  const group = groups.find((g) => toId(g.id) === toId(msg.groupId));
  if (!group) return res.status(404).json({ message: "Group not found" });

  if (!isGroupAdmin(group, senderId))
    return res.status(403).json({ message: "Only admins can send reminders" });

  const members = group.members.filter(Boolean);
  const seen = msg.seenBy ? Array.from(msg.seenBy) : [];
  const notSeenMembers = members.filter(
    (uid) => !seen.map(toId).includes(toId(uid))
  );

  notSeenMembers.forEach((uid) => {
    const sockId = activeUsers[uid];
    if (sockId) {
      io.to(sockId).emit("nudge", {
        text: `Reminder: You have an unread message in group ${group.name}`,
      });
    }
  });

  res.json({
    message: "Reminder sent to unseen members.",
    notSeenCount: notSeenMembers.length,
  });
});

// --- Socket.io setup ---
io.on("connection", (socket) => {
  socket.on("register", (uid) => {
    const id = toId(uid);
    if (id) activeUsers[id] = socket.id;
  });

  socket.on("send-message", (data) => {
    if (data?.id && messages.some((m) => toId(m.id) === toId(data.id))) return;
    const packet = {
      id: toId(data.id || nowMs()),
      clientId: data.clientId || null,
      type: data.type || "direct",
      sender: toId(data.sender),
      recipient: data.recipient ? toId(data.recipient) : null,
      groupId: data.groupId ? toId(data.groupId) : null,
      content: data.content,
      timestamp: data.timestamp || new Date(),
      sent: true,
    };
    if (packet.type === "direct") {
      const r = activeUsers[toId(packet.recipient)],
        s = activeUsers[toId(packet.sender)];
      if (r) io.to(r).emit("receive-message", packet);
      if (s) io.to(s).emit("receive-message", packet);
    } else {
      const group = groups.find((g) => toId(g.id) === toId(packet.groupId));
      if (group)
        group.members.forEach((uid) => {
          const sock = activeUsers[toId(uid)];
          if (sock) io.to(sock).emit("receive-message", packet);
        });
    }
  });

  socket.on("disconnect", () => {
    for (const k in activeUsers)
      if (activeUsers[k] === socket.id) delete activeUsers[k];
  });
});

// --- Cron job for scheduled messages ---
cron.schedule("* * * * *", () => {
  const now = new Date();
  messages.forEach((m) => {
    if (
      m.isScheduled &&
      !m.sent &&
      m.scheduledTime &&
      new Date(m.scheduledTime) <= now
    ) {
      const packet = {
        id: String(m.id),
        clientId: m.clientId || null,
        type: m.type,
        sender: m.sender,
        recipient: m.recipient || null,
        groupId: m.groupId || null,
        content: m.content,
        timestamp: now,
        sent: true,
      };
      if (m.type === "direct") {
        const r = activeUsers[toId(m.recipient)],
          s = activeUsers[toId(m.sender)];
        if (r) io.to(r).emit("receive-message", packet);
        if (s) io.to(s).emit("receive-message", packet);
      } else {
        const group = groups.find((g) => toId(g.id) === toId(m.groupId));
        if (group) {
          group.members.forEach((uid) => {
            const sock = activeUsers[toId(uid)];
            if (sock) io.to(sock).emit("receive-message", packet);
          });
          m.deliveredTo = new Set(group.members.map(toId));
          m.seenBy = m.seenBy || new Set();
          m.seenBy.add(toId(m.sender));
        }
      }
      m.sent = true;
      if (m.recurrence && m.recurrence !== "none") {
        const next = new Date(m.scheduledTime);
        if (m.recurrence === "daily") next.setDate(next.getDate() + 1);
        if (m.recurrence === "weekly") next.setDate(next.getDate() + 7);
        if (m.recurrence === "monthly") next.setMonth(next.getMonth() + 1);
        messages.push({
          ...m,
          id: nowMs(),
          scheduledTime: next,
          sent: false,
          timestamp: new Date(),
          deliveredTo: new Set([m.sender]),
          seenBy: new Set([m.sender]),
        });
      }
    }
  });
});

server.listen(process.env.PORT || 5000, () => {
  console.log(`Server running on port ${process.env.PORT || 5000}`);
});
