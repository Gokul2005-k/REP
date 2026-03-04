import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import io from "socket.io-client";
import "./Chat.css";

const API = "http://localhost:5000";
const socket = io(API);

const toId = (value) => (value === null || value === undefined ? "" : String(value));
const getUserId = (u) => toId(u?.id || u?._id);

const safeParseArray = (raw) => {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const makeMessageKey = (msg) => {
  const stableId = toId(msg?.id || msg?.clientId);
  if (stableId) return stableId;
  return [
    msg?.type || "na",
    toId(msg?.sender),
    toId(msg?.recipient),
    toId(msg?.groupId),
    toId(msg?.timestamp),
    msg?.content || "",
  ].join("|");
};

const mergeMessages = (...messageLists) => {
  const map = new Map();
  messageLists.flat().forEach((msg) => {
    if (!msg) return;
    const normalized = {
      ...msg,
      id: msg.id ? toId(msg.id) : msg.id,
      clientId: msg.clientId ? toId(msg.clientId) : msg.clientId,
      sender: toId(msg.sender),
      recipient: msg.recipient ? toId(msg.recipient) : msg.recipient,
      groupId: msg.groupId ? toId(msg.groupId) : msg.groupId,
    };
    map.set(makeMessageKey(normalized), normalized);
  });

  return Array.from(map.values()).sort((a, b) => {
    const x = new Date(a.timestamp || a.scheduledTime || 0).getTime();
    const y = new Date(b.timestamp || b.scheduledTime || 0).getTime();
    return x - y;
  });
};

const normalizeMessage = (msg) => ({
  ...msg,
  id: msg?.id ? toId(msg.id) : msg?.id,
  clientId: msg?.clientId ? toId(msg.clientId) : msg?.clientId,
  sender: toId(msg?.sender),
  recipient: msg?.recipient ? toId(msg.recipient) : msg?.recipient,
  groupId: msg?.groupId ? toId(msg.groupId) : msg?.groupId,
});

export default function Chat({ user, setUser }) {
  const userId = getUserId(user);
  const cacheKey = `chatMessages:${userId}`;

  const [tab, setTab] = useState("direct");
  const [users, setUsers] = useState([]);
  const [groups, setGroups] = useState([]);
  const [selectedUser, setSelectedUser] = useState(null);
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [messages, setMessages] = useState([]);
  const [newMessage, setNewMessage] = useState("");
  const [showScheduler, setShowScheduler] = useState(false);
  const [scheduleData, setScheduleData] = useState({
    scheduledTime: "",
    recurrence: "none",
  });

  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupMembers, setNewGroupMembers] = useState([]);
  const [memberSearch, setMemberSearch] = useState("");

  const [infoOpen, setInfoOpen] = useState(false);
  const [infoData, setInfoData] = useState(null);
  const [adminPanelOpen, setAdminPanelOpen] = useState(false);

  const messagesEndRef = useRef(null);

  const saveCache = useCallback(
    (arr) => {
      localStorage.setItem(cacheKey, JSON.stringify(arr));
    },
    [cacheKey]
  );

  const loadCache = useCallback(
    () => safeParseArray(localStorage.getItem(cacheKey)),
    [cacheKey]
  );

  const notify = useCallback((text) => {
    try {
      if (Notification.permission === "granted") {
        new Notification(text);
        return;
      }
    } catch {
      // Fallback handled below.
    }
    alert(text);
  }, []);

  const upsertMessages = useCallback(
    (incoming) => {
      setMessages((prev) => {
        const normalizedIncoming = (incoming || []).map(normalizeMessage);
        let base = [...prev];

        // If server delivers a scheduled message with a real id and the same clientId,
        // remove the local placeholder to avoid duplicate entries.
        normalizedIncoming.forEach((msg) => {
          const clientId = toId(msg.clientId);
          const id = toId(msg.id);
          if (clientId && id && clientId !== id) {
            base = base.filter((m) => {
              const mId = toId(m.id);
              const mClientId = toId(m.clientId);
              return mId !== clientId && mClientId !== clientId;
            });
          }
        });

        const merged = mergeMessages(base, normalizedIncoming);
        saveCache(merged);
        return merged;
      });
    },
    [saveCache]
  );

  useEffect(() => {
    if (!userId) return;
    const initial = loadCache();
    setMessages(initial);
  }, [userId, loadCache]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (!userId) return;

    let cancelled = false;

    const loadSidebarData = async () => {
      try {
        const [usersRes, groupsRes] = await Promise.all([
          axios.get(`${API}/api/auth/users`),
          axios.get(`${API}/api/groups/${userId}`),
        ]);

        if (cancelled) return;

        const nextUsers = (usersRes.data || []).filter(
          (u) => toId(u._id) !== userId
        );
        setUsers(nextUsers);
        setGroups(groupsRes.data || []);
      } catch {
        if (!cancelled) {
          setUsers([]);
          setGroups([]);
        }
      }
    };

    loadSidebarData();
    socket.emit("register", userId);

    const onReceiveMessage = (data) => {
      const payload = normalizeMessage({ ...data, sent: true });
      upsertMessages([payload]);
      if (toId(data.sender) !== userId) notify("New message delivered");
    };

    const onNudge = (payload) => notify(payload?.text || "Reminder");

    const onMessageDeleted = ({ messageId }) => {
      const idToDelete = toId(messageId);
      setMessages((prev) => {
        const filtered = prev.filter(
          (msg) =>
            toId(msg.id) !== idToDelete && toId(msg.clientId) !== idToDelete
        );
        saveCache(filtered);
        return filtered;
      });
    };

    socket.on("receive-message", onReceiveMessage);
    socket.on("nudge", onNudge);
    socket.on("message-deleted", onMessageDeleted);

    return () => {
      cancelled = true;
      socket.off("receive-message", onReceiveMessage);
      socket.off("nudge", onNudge);
      socket.off("message-deleted", onMessageDeleted);
    };
  }, [userId, notify, saveCache, upsertMessages]);

  const selectedUserId = toId(selectedUser?._id || selectedUser?.id);
  const selectedGroupId = toId(selectedGroup?.id || selectedGroup?._id);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;

    const loadDirect = async () => {
      if (!selectedUserId) return;
      try {
        const res = await axios.get(
          `${API}/api/messages/conversation/${userId}/${selectedUserId}`
        );
        if (cancelled) return;
        upsertMessages(res.data || []);
      } catch {
        // Keep cached messages on fetch failure.
      }
    };

    const loadGroup = async () => {
      if (!selectedGroupId) return;
      try {
        const res = await axios.get(`${API}/api/messages/group/${selectedGroupId}`);
        if (cancelled) return;

        const fetched = res.data || [];
        upsertMessages(fetched);

        for (const msg of fetched) {
          if (
            msg?.type === "group" &&
            msg?.sent &&
            msg?.id &&
            !toId(msg.id).startsWith("c_")
          ) {
            try {
              await axios.post(`${API}/api/messages/${msg.id}/seen`, { userId });
            } catch {
              // Seen tracking can fail silently.
            }
          }
        }
      } catch {
        // Keep cached messages on fetch failure.
      }
    };

    if (tab === "direct") loadDirect();
    if (tab === "group") loadGroup();

    return () => {
      cancelled = true;
    };
  }, [tab, selectedUserId, selectedGroupId, userId, upsertMessages]);

  const createGroup = async () => {
    if (!newGroupName.trim()) {
      alert("Enter group name");
      return;
    }

    const uniqueMembers = Array.from(
      new Set(newGroupMembers.map(toId).filter((id) => id && id !== userId))
    );

    try {
      const res = await axios.post(`${API}/api/groups`, {
        name: newGroupName.trim(),
        members: uniqueMembers,
        createdBy: userId,
      });

      setGroups((prev) => [res.data, ...prev]);
      setNewGroupName("");
      setNewGroupMembers([]);
      setTab("group");
      setSelectedGroup(res.data);
      setSelectedUser(null);
    } catch {
      alert("Failed to create group");
    }
  };

  const addMembersToGroup = async () => {
    if (!selectedGroupId) return;
    const uniqueMembers = Array.from(
      new Set(newGroupMembers.map(toId).filter((id) => id && id !== userId))
    );
    if (!uniqueMembers.length) return;

    try {
      const res = await axios.post(`${API}/api/groups/${selectedGroupId}/members`, {
        members: uniqueMembers,
        requesterId: userId,
      });
      setGroups((prev) => prev.map((g) => (toId(g.id) === toId(res.data.id) ? res.data : g)));
      setSelectedGroup(res.data);
      setNewGroupMembers([]);
      alert("Members added");
    } catch (err) {
      alert(err.response?.data?.message || "Failed to add members");
    }
  };

  const changeAdmin = async (targetId, action) => {
    if (!selectedGroupId) return;
    try {
      const res = await axios.post(`${API}/api/groups/${selectedGroupId}/admins`, {
        requesterId: userId,
        targetId: toId(targetId),
        action,
      });
      setGroups((prev) => prev.map((g) => (toId(g.id) === toId(res.data.id) ? res.data : g)));
      setSelectedGroup(res.data);
      alert(`Admin ${action}d`);
    } catch (err) {
      alert(err.response?.data?.message || "Failed to update admin");
    }
  };

  const genMessageId = (prefix) =>
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const sendOrSchedule = async () => {
    const content = newMessage.trim();
    if (!content) return;

    const isDirect = tab === "direct";
    if (isDirect && !selectedUserId) return;
    if (!isDirect && !selectedGroupId) return;

    if (showScheduler) {
      const when = new Date(scheduleData.scheduledTime);
      if (!scheduleData.scheduledTime || when.getTime() <= Date.now()) {
        alert("Please select a future time for scheduling.");
        return;
      }
    }

    let rollbackId = "";
    let rollbackClientId = "";

    try {
      if (showScheduler) {
        const clientId = genMessageId("c");
        rollbackClientId = clientId;
        const placeholder = {
          id: clientId,
          clientId,
          type: isDirect ? "direct" : "group",
          sender: userId,
          recipient: isDirect ? selectedUserId : null,
          groupId: isDirect ? null : selectedGroupId,
          content,
          isScheduled: true,
          scheduledTime: new Date(scheduleData.scheduledTime),
          recurrence: scheduleData.recurrence || "none",
          timestamp: new Date(),
          sent: false,
          status: "scheduled",
        };

        upsertMessages([placeholder]);

        await axios.post(`${API}/api/messages/send`, {
          type: placeholder.type,
          sender: placeholder.sender,
          recipient: placeholder.recipient,
          groupId: placeholder.groupId,
          content: placeholder.content,
          isScheduled: true,
          scheduledTime: placeholder.scheduledTime,
          recurrence: placeholder.recurrence,
          timestamp: placeholder.timestamp,
          clientId,
        });

        alert(
          `Message scheduled for ${new Date(scheduleData.scheduledTime).toLocaleString()}`
        );
      } else {
        const id = genMessageId("m");
        rollbackId = id;
        const packet = {
          id,
          type: isDirect ? "direct" : "group",
          sender: userId,
          recipient: isDirect ? selectedUserId : null,
          groupId: isDirect ? null : selectedGroupId,
          content,
          isScheduled: false,
          scheduledTime: null,
          recurrence: "none",
          timestamp: new Date(),
          sent: true,
        };

        upsertMessages([packet]);
        await axios.post(`${API}/api/messages/send`, packet);
      }

      setNewMessage("");
      setShowScheduler(false);
      setScheduleData({ scheduledTime: "", recurrence: "none" });
    } catch (err) {
      // Roll back optimistic message on failed send/schedule.
      setMessages((prev) => {
        const rollback = prev.filter((m) => {
          if (rollbackClientId) {
            return (
              toId(m.clientId) !== rollbackClientId &&
              toId(m.id) !== rollbackClientId
            );
          }
          if (rollbackId) return toId(m.id) !== rollbackId;
          return true;
        });
        saveCache(rollback);
        return rollback;
      });
      alert(err.response?.data?.message || "Failed to send. Try again.");
    }
  };

  const openInfo = async (msg) => {
    if (msg.type !== "group" || !selectedGroupId) return;
    const isAdmin = (selectedGroup?.admins || []).map(toId).includes(userId);
    if (!isAdmin) {
      alert("Admins only");
      return;
    }

    const messageId = toId(msg.id);
    if (!messageId || messageId.startsWith("c_")) {
      alert("Info available after delivery");
      return;
    }

    try {
      const res = await axios.get(`${API}/api/messages/${messageId}/info`);
      setInfoData(res.data);
      setInfoOpen(true);
    } catch {
      alert("Failed to load info");
    }
  };

  const sendReminderToUnseen = async () => {
    const messageId = toId(infoData?.messageId);
    if (!messageId) return;

    try {
      await axios.post(`${API}/api/messages/${messageId}/nudge`, { senderId: userId });
      alert("Reminder sent to unseen members.");
    } catch (err) {
      alert(err.response?.data?.message || "Failed to send reminder");
    }
  };

  const deleteMessage = async (msg) => {
    if (!window.confirm("Delete this message?")) return;

    const msgId = toId(msg.id);
    const clientId = toId(msg.clientId);

    const isLocalPlaceholder =
      !msgId || msgId.startsWith("c_") || (msg.sent === false && msg.isScheduled === true);

    if (isLocalPlaceholder) {
      setMessages((prev) => {
        const filtered = prev.filter(
          (m) => toId(m.clientId) !== clientId && toId(m.id) !== msgId
        );
        saveCache(filtered);
        return filtered;
      });
      return;
    }

    try {
      await axios.delete(`${API}/api/messages/${msgId}`, {
        data: { requesterId: userId },
      });
    } catch (err) {
      alert(err.response?.data?.message || "Failed to delete message");
    }
  };

  const filteredUsers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) => {
      const name = (u.username || "").toLowerCase();
      const email = (u.email || "").toLowerCase();
      return name.includes(q) || email.includes(q);
    });
  }, [users, memberSearch]);

  const visibleThread = (msg) => {
    const sender = toId(msg.sender);
    const recipient = toId(msg.recipient);
    const groupId = toId(msg.groupId);

    if (tab === "direct" && selectedUserId) {
      return (
        msg.type === "direct" &&
        ((sender === userId && recipient === selectedUserId) ||
          (sender === selectedUserId && recipient === userId))
      );
    }
    if (tab === "group" && selectedGroupId) {
      return msg.type === "group" && groupId === selectedGroupId;
    }
    return false;
  };

  const isAdmin = selectedGroup
    ? (selectedGroup.admins || []).map(toId).includes(userId)
    : false;

  const handleLogout = () => {
    localStorage.removeItem("user");
    setUser(null);
  };

  const clearChatHistory = () => {
    if (!window.confirm("Clear all local chat history?")) return;
    localStorage.removeItem(cacheKey);
    setMessages([]);
  };

  if (!userId) {
    return (
      <div className="chat-container">
        <div className="chat-area">
          <div className="no-chat-selected">
            <p>Invalid user session. Please login again.</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-container">
      <div className="sidebar">
        <div className="user-info">
          <h3>{user?.username || "User"}</h3>
          <button onClick={handleLogout}>Logout</button>
        </div>

        <div className="tabs">
          <button
            className={tab === "direct" ? "active" : ""}
            onClick={() => {
              setTab("direct");
              setSelectedGroup(null);
            }}
          >
            Direct
          </button>
          <button
            className={tab === "group" ? "active" : ""}
            onClick={() => {
              setTab("group");
              setSelectedUser(null);
            }}
          >
            Groups
          </button>
        </div>

        {tab === "direct" ? (
          <div className="users-list">
            <h4>Users</h4>
            {users.map((u) => (
              <div
                key={toId(u._id || u.id)}
                className={`user-item ${selectedUserId === toId(u._id || u.id) ? "active" : ""}`}
                onClick={() => setSelectedUser(u)}
              >
                {u.username}
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="group-create">
              <input
                type="text"
                placeholder="New group name"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
              />
              <input
                type="text"
                placeholder="Search members"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
              />
              <div className="members-list">
                {filteredUsers.map((u) => {
                  const memberId = toId(u._id || u.id);
                  return (
                    <label key={memberId} className="member-item">
                      <input
                        type="checkbox"
                        checked={newGroupMembers.map(toId).includes(memberId)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setNewGroupMembers((prev) =>
                            checked
                              ? Array.from(new Set([...prev.map(toId), memberId]))
                              : prev.map(toId).filter((id) => id !== memberId)
                          );
                        }}
                      />
                      <span>{u.username}</span>
                    </label>
                  );
                })}
              </div>
              <button onClick={createGroup}>Create Group</button>
            </div>

            <div className="users-list">
              <h4>Your Groups</h4>
              {groups.map((g) => (
                <div
                  key={toId(g.id)}
                  className={`user-item ${selectedGroupId === toId(g.id) ? "active" : ""}`}
                  onClick={() => setSelectedGroup(g)}
                >
                  {g.name} - {g.members?.length || 0} members{" "}
                  {g.admins?.map(toId).includes(userId) ? "- Admin" : ""}
                </div>
              ))}
            </div>

            {selectedGroup && isAdmin && (
              <div className="group-manage">
                <div className="manage-head">
                  <h4>Manage Admins</h4>
                  <button className="small" onClick={() => setAdminPanelOpen((s) => !s)}>
                    {adminPanelOpen ? "Close" : "Open"}
                  </button>
                </div>
                {adminPanelOpen && (
                  <div className="members-list">
                    {(selectedGroup.members || []).map((uid) => {
                      const memberId = toId(uid);
                      const username =
                        users.find((u) => toId(u._id || u.id) === memberId)?.username ||
                        (memberId === userId ? "You" : memberId);
                      return (
                        <div key={memberId} className="member-item">
                          <span>{username}</span>
                          <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                            {!selectedGroup.admins?.map(toId).includes(memberId) && (
                              <button className="mini" onClick={() => changeAdmin(memberId, "promote")}>
                                Promote
                              </button>
                            )}
                            {selectedGroup.admins?.map(toId).includes(memberId) &&
                              memberId !== toId(selectedGroup.createdBy) && (
                                <button
                                  className="mini warn"
                                  onClick={() => changeAdmin(memberId, "demote")}
                                >
                                  Demote
                                </button>
                              )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {selectedGroup && (
              <div className="group-manage">
                <h4>Add Members</h4>
                <div className="members-list">
                  {filteredUsers
                    .filter((u) => !(selectedGroup.members || []).map(toId).includes(toId(u._id || u.id)))
                    .map((u) => {
                      const memberId = toId(u._id || u.id);
                      return (
                        <label key={memberId} className="member-item">
                          <input
                            type="checkbox"
                            checked={newGroupMembers.map(toId).includes(memberId)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setNewGroupMembers((prev) =>
                                checked
                                  ? Array.from(new Set([...prev.map(toId), memberId]))
                                  : prev.map(toId).filter((id) => id !== memberId)
                              );
                            }}
                          />
                          <span>{u.username}</span>
                        </label>
                      );
                    })}
                </div>
                {isAdmin && <button onClick={addMembersToGroup}>Add Selected</button>}
              </div>
            )}
          </>
        )}

        <button onClick={clearChatHistory} className="clear-history-btn">
          Clear All History
        </button>
      </div>

      <div className="chat-area">
        {(tab === "direct" && selectedUserId) || (tab === "group" && selectedGroupId) ? (
          <>
            <div className="chat-header">
              <h3>{tab === "direct" ? `Chat with ${selectedUser?.username}` : selectedGroup?.name}</h3>
            </div>

            <div className="messages-container">
              {messages.filter(visibleThread).map((msg) => (
                <div key={makeMessageKey(msg)} className={`message ${toId(msg.sender) === userId ? "sent" : "received"}`}>
                  <div className="message-content">
                    {msg.content}
                    {msg.isScheduled && msg.sent === false && toId(msg.sender) === userId ? (
                      <span className="message-time">
                        Scheduled for {new Date(msg.scheduledTime).toLocaleString()}
                      </span>
                    ) : (
                      <span className="message-time">{new Date(msg.timestamp).toLocaleTimeString()}</span>
                    )}
                  </div>

                  {(toId(msg.sender) === userId ||
                    (msg.type === "group" && (selectedGroup?.admins || []).map(toId).includes(userId))) && (
                    <button className="msg-delete" onClick={() => deleteMessage(msg)}>
                      Delete
                    </button>
                  )}

                  {msg.type === "group" &&
                    (selectedGroup?.admins || []).map(toId).includes(userId) && (
                      <button className="msg-info" onClick={() => openInfo(msg)}>
                        Info
                      </button>
                    )}
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>

            <div className="message-input-container">
              <button
                onClick={() => setShowScheduler((prev) => !prev)}
                className="schedule-btn"
              >
                {showScheduler ? "Cancel Schedule" : "Schedule Message"}
              </button>

              {showScheduler && (
                <div className="scheduler-options">
                  <input
                    type="datetime-local"
                    value={scheduleData.scheduledTime}
                    onChange={(e) =>
                      setScheduleData((prev) => ({ ...prev, scheduledTime: e.target.value }))
                    }
                    min={new Date().toISOString().slice(0, 16)}
                  />
                  <select
                    value={scheduleData.recurrence}
                    onChange={(e) =>
                      setScheduleData((prev) => ({ ...prev, recurrence: e.target.value }))
                    }
                  >
                    <option value="none">One Time</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                </div>
              )}

              <div className="input-row">
                <input
                  type="text"
                  value={newMessage}
                  onChange={(e) => setNewMessage(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && sendOrSchedule()}
                  placeholder={showScheduler ? "Type scheduled message..." : "Type a message..."}
                />
                <button onClick={sendOrSchedule}>{showScheduler ? "Schedule" : "Send"}</button>
              </div>
            </div>
          </>
        ) : (
          <div className="no-chat-selected">
            <p>
              {tab === "direct"
                ? "Select a user to start chatting"
                : "Select or create a group to start chatting"}
            </p>
          </div>
        )}
      </div>

      {infoOpen && infoData && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setInfoOpen(false);
            setInfoData(null);
          }}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>Message info</h3>
            <p>
              <strong>Seen:</strong>
            </p>
            <ul>
              {infoData.seenUsers?.length ? (
                infoData.seenUsers.map((name) => <li key={`seen-${name}`}>{name}</li>)
              ) : (
                <li>No one yet</li>
              )}
            </ul>
            <p>
              <strong>Not seen:</strong>
            </p>
            <ul>
              {infoData.notSeenUsers?.length ? (
                infoData.notSeenUsers.map((name) => <li key={`ns-${name}`}>{name}</li>)
              ) : (
                <li>Everyone has seen</li>
              )}
            </ul>
            <div className="modal-actions">
              {infoData.notSeenUsers?.length > 0 &&
                (selectedGroup?.admins || []).map(toId).includes(userId) && (
                  <button onClick={sendReminderToUnseen}>Send reminder</button>
                )}
              <button
                onClick={() => {
                  setInfoOpen(false);
                  setInfoData(null);
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
