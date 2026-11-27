'use strict';

// Tracks which users currently have at least one connected socket.
function createPresence() {
  const sockets = new Map(); // userId -> Set<socketId>

  const add = (userId, socketId) => {
    if (!sockets.has(userId)) sockets.set(userId, new Set());
    sockets.get(userId).add(socketId);
    return sockets.get(userId).size;
  };

  const remove = (userId, socketId) => {
    const set = sockets.get(userId);
    if (!set) return 0;
    set.delete(socketId);
    if (!set.size) sockets.delete(userId);
    return set.size;
  };

  return {
    add,
    remove,
    isOnline: (userId) => sockets.has(userId),
    onlineCount: () => sockets.size,
    clear: () => sockets.clear(),
  };
}

module.exports = { createPresence };
