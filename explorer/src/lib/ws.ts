'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { getIndexerWsUrl } from './config';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export interface WSMessage {
  type: string;
  data: any;
  [key: string]: any;
}

// Shared singleton WebSocket connection
let socket: WebSocket | null = null;
let msgListeners = new Set<(msg: WSMessage) => void>();
let stateListeners = new Set<(state: ConnectionState) => void>();
let connState: ConnectionState = 'disconnected';
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let refCount = 0;

function setConnState(s: ConnectionState) {
  connState = s;
  stateListeners.forEach(fn => fn(s));
}

function doConnect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;

  setConnState('connecting');
  try {
    socket = new WebSocket(getIndexerWsUrl());
  } catch {
    setConnState('disconnected');
    scheduleReconnect();
    return;
  }

  socket.onopen = () => setConnState('connected');

  socket.onclose = () => {
    setConnState('disconnected');
    scheduleReconnect();
  };

  socket.onerror = () => {};

  socket.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      msgListeners.forEach(fn => fn(msg));
    } catch {}
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (refCount > 0) doConnect();
  }, 2000);
}

export function sendWS(data: any) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(data));
  }
}

/**
 * Shared WebSocket hook. Auto-connects on first mount, reconnects on drop.
 * All components share one socket instance.
 * Optional onStateChange callback fires on connect/disconnect for REST re-seeding.
 */
export function useWebSocket(
  onMessage?: (msg: WSMessage) => void,
  onStateChange?: (state: ConnectionState) => void,
) {
  const [state, setState] = useState<ConnectionState>(connState);
  const cbRef = useRef(onMessage);
  cbRef.current = onMessage;
  const stateRef = useRef(onStateChange);
  stateRef.current = onStateChange;

  useEffect(() => {
    refCount++;

    const stateHandler = (s: ConnectionState) => {
      setState(s);
      stateRef.current?.(s);
    };
    stateListeners.add(stateHandler);

    const msgHandler = (msg: WSMessage) => cbRef.current?.(msg);
    if (onMessage) msgListeners.add(msgHandler);

    doConnect();
    setState(connState);

    return () => {
      stateListeners.delete(stateHandler);
      msgListeners.delete(msgHandler);
      refCount--;
      // Don't disconnect — other components may still be using it
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return { state, send: sendWS };
}
