import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { getSocket } from '../lib/socket';

export type SocketStatus = 'connecting' | 'connected' | 'disconnected';

export interface SocketContextValue {
  socket: Socket;
  status: SocketStatus;
}

/**
 * Gives the whole panel one Socket.IO connection plus its live status. The
 * socket is created lazily and torn down when the app unmounts.
 */
export function useSocket(): SocketContextValue {
  const [socket] = useState<Socket>(() => getSocket());
  const [status, setStatus] = useState<SocketStatus>(() =>
    socket.connected ? 'connected' : socket.active ? 'connecting' : 'disconnected',
  );

  useEffect(() => {
    const onConnect = () => setStatus('connected');
    const onDisconnect = () => setStatus('disconnected');
    const onConnectError = () => setStatus('disconnected');

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.io.on('reconnect_attempt', () => setStatus('connecting'));
    socket.io.on('error', onConnectError);

    if (!socket.connected) socket.connect();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.io.off('reconnect_attempt', onConnect);
      socket.io.off('error', onConnectError);
    };
  }, [socket]);

  return { socket, status };
}

/**
 * Subscribes to a socket event for the lifetime of the component. The handler
 * is held in a ref so inline arrow functions do not force a resubscribe on
 * every render.
 */
export function useSocketEvent<T>(
  socket: Socket,
  event: string,
  handler: (payload: T) => void,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    const listener = (payload: T) => handlerRef.current(payload);
    socket.on(event, listener);
    return () => {
      socket.off(event, listener);
    };
  }, [socket, event]);
}
