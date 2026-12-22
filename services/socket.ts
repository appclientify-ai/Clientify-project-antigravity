import { io, Socket } from 'socket.io-client';
import { SOCKET_URL } from '../constants';

const HIDDEN_PAUSE_MS = 2 * 60 * 1000;
const IDLE_PAUSE_MS = 10 * 60 * 1000;
const ACTIVITY_THROTTLE_MS = 15 * 1000;

const getStoredToken = (): string => {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.match(/(?:^|; )clientify_token=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : '';
};

class SocketService {
  private socket: Socket | null = null;
  private handlers: { [key: string]: ((...args: any[]) => void)[] } = {};
  private shouldStayConnected = false;
  private isPaused = false;
  private listenersBound = false;
  private hiddenTimer: number | null = null;
  private idleTimer: number | null = null;
  private lastActivityAt = Date.now();
  private lastTimerResetAt = 0;

  private clearTimers() {
    if (typeof window === 'undefined') return;
    if (this.hiddenTimer !== null) {
      window.clearTimeout(this.hiddenTimer);
      this.hiddenTimer = null;
    }
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleCheck() {
    if (typeof window === 'undefined' || !this.shouldStayConnected) return;
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
    }
    this.idleTimer = window.setTimeout(() => {
      if (Date.now() - this.lastActivityAt >= IDLE_PAUSE_MS - 1000) {
        this.pauseConnection('idle');
      }
    }, IDLE_PAUSE_MS);
  }

  private pauseConnection(reason: 'hidden' | 'idle') {
    if (!this.shouldStayConnected) return;
    this.clearTimers();
    this.isPaused = true;
    if (this.socket?.connected) {
      console.debug(`💤 Pausing Vault Sync (${reason}) so server can sleep when inactive`);
      this.socket.disconnect();
    }
  }

  private resumeConnection() {
    if (!this.shouldStayConnected) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.lastActivityAt = Date.now();
    this.scheduleIdleCheck();
    if (this.isPaused || !this.socket?.connected) {
      this.isPaused = false;
      this.connect();
    }
  }

  private bindLifecycleListeners() {
    if (this.listenersBound || typeof window === 'undefined' || typeof document === 'undefined') return;
    this.listenersBound = true;

    const handleActivity = () => {
      const now = Date.now();
      this.lastActivityAt = now;
      if (!this.shouldStayConnected) return;
      if (this.isPaused && document.visibilityState === 'visible') {
        this.resumeConnection();
        window.dispatchEvent(new CustomEvent('clientify_tab_resumed'));
        return;
      }
      if (now - this.lastTimerResetAt >= ACTIVITY_THROTTLE_MS) {
        this.lastTimerResetAt = now;
        this.scheduleIdleCheck();
      }
    };

    const handleVisibility = () => {
      if (!this.shouldStayConnected) return;
      if (document.visibilityState === 'hidden') {
        if (this.hiddenTimer !== null) window.clearTimeout(this.hiddenTimer);
        this.hiddenTimer = window.setTimeout(() => {
          this.pauseConnection('hidden');
        }, HIDDEN_PAUSE_MS);
      } else {
        if (this.hiddenTimer !== null) {
          window.clearTimeout(this.hiddenTimer);
          this.hiddenTimer = null;
        }
        this.resumeConnection();
        window.dispatchEvent(new CustomEvent('clientify_tab_resumed'));
      }
    };

    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity, { passive: true });
    window.addEventListener('touchstart', handleActivity, { passive: true });
    window.addEventListener('focus', handleVisibility);
    document.addEventListener('visibilitychange', handleVisibility);
  }

  connect() {
    const token = getStoredToken();
    this.shouldStayConnected = true;
    this.isPaused = false;
    this.lastActivityAt = Date.now();
    this.bindLifecycleListeners();
    this.scheduleIdleCheck();

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }

    if (this.socket) {
      if (!this.socket.connected) {
        if (token) {
          this.socket.auth = { token };
        }
        this.socket.connect();
      }
      return;
    }

    try {
      this.socket = io(SOCKET_URL, {
        transports: ['polling', 'websocket'],
        reconnection: true,
        reconnectionAttempts: 5,
        reconnectionDelay: 2000,
        reconnectionDelayMax: 15000,
        timeout: 10000,
        auth: token ? { token } : undefined,
      } as any);

      this.socket.on('connect', () => {
        console.debug('⚡ Unified Vault Sync Connected');
        if (token) {
          this.socket?.emit('authenticate', token);
        }
        this.trigger('connect', {});
      });

      this.socket.onAny((event, ...args) => {
        this.trigger(event, args[0]);
      });

      this.socket.on('db_item_change', (payload) => {
        console.debug('Real-time update received:', payload);
        window.dispatchEvent(new CustomEvent('clientify_db_change', { detail: payload }));
      });

      this.socket.on('disconnect', (reason) => {
        console.warn('🔌 Vault Sync Interrupted:', reason);
        this.trigger('disconnect', { reason });
      });

      Object.entries(this.handlers).forEach(([ev, fns]) => {
        fns.forEach(fn => this.socket?.on(ev, fn));
      });
    } catch (e) {
      console.warn('Socket connection error. Real-time features may be limited.');
    }
  }

  isUserIdle(idleThresholdMs = IDLE_PAUSE_MS): boolean {
    return Date.now() - this.lastActivityAt >= idleThresholdMs;
  }

  on(event: string, callback: (data: any) => void) {
    if (!this.handlers[event]) this.handlers[event] = [];
    if (!this.handlers[event].includes(callback)) {
      this.handlers[event].push(callback);
    }
    this.socket?.on(event, callback);
  }

  off(event: string, callback: (data: any) => void) {
    if (this.handlers[event]) {
      this.handlers[event] = this.handlers[event].filter(cb => cb !== callback);
    }
    this.socket?.off(event, callback);
  }

  private trigger(event: string, data: any) {
    this.handlers[event]?.forEach(cb => cb(data));
  }

  emit(event: string, data?: any) {
    if (this.socket?.connected) {
      this.socket.emit(event, data);
    } else {
      console.debug(`[Sync Delayed] ${event}`, data);
    }
  }

  disconnect() {
    this.shouldStayConnected = false;
    this.isPaused = false;
    this.clearTimers();
    this.socket?.disconnect();
    this.socket = null;
  }
}

export const socketService = new SocketService();
