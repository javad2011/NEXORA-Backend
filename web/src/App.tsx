import { useEffect, useRef, useState } from 'react';
import * as api from './api';
import { languageDir, languages, translate, type Language, type TranslationKey } from './i18n';

type AuthMode = 'login' | 'register';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? '').join('') || 'N';
}

function timeLabel(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function Bubble({ message, own }: { message: api.ChatMessage; own: boolean }): JSX.Element {
  return (
    <div className={`bubble-row ${own ? 'own' : ''}`}>
      <div className={`bubble ${own ? 'bubble-own' : ''}`}>
        {!own && <div className="bubble-author">{message.sender.displayName}</div>}
        <div className="bubble-text" dir="auto">{message.body}</div>
        <div className="bubble-time" dir="ltr">{timeLabel(message.createdAt)}</div>
      </div>
    </div>
  );
}

export function App(): JSX.Element {
  const [language, setLanguage] = useState<Language>(() => {
    const stored = localStorage.getItem('nexora.lang');
    return stored === 'fa' || stored === 'ar' || stored === 'es' ? stored : 'en';
  });
  const t = (key: TranslationKey): string => translate(language, key);

  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<api.Me | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  const [chats, setChats] = useState<api.ChatSummary[]>([]);
  const [activeChat, setActiveChat] = useState<api.ChatSummary | null>(null);
  const [messages, setMessages] = useState<api.ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<api.ChatUser[]>([]);
  const [wsConnected, setWsConnected] = useState(false);
  const [appError, setAppError] = useState('');

  const activeChatIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    localStorage.setItem('nexora.lang', language);
    document.documentElement.lang = language;
    document.documentElement.dir = languageDir(language);
  }, [language]);

  useEffect(() => {
    activeChatIdRef.current = activeChat?.id ?? null;
  }, [activeChat?.id]);

  useEffect(() => {
    void (async () => {
      const token = await api.refreshAccessToken();
      if (token) {
        try {
          setUser(await api.me());
        } catch {
          setUser(null);
        }
      }
      setBooting(false);
    })();
  }, []);

  async function loadChats(): Promise<void> {
    try {
      setChats(await api.listChats());
      setAppError('');
    } catch (error) {
      setAppError(error instanceof Error ? error.message : t('error'));
    }
  }

  useEffect(() => {
    if (!user) {
      setChats([]);
      setActiveChat(null);
      setMessages([]);
      return;
    }
    void loadChats();
  }, [user?.id]);

  useEffect(() => {
    if (!user) return;
    let closed = false;
    let socket: WebSocket | null = null;
    let retry = 0;
    let timer: number | undefined;

    const connect = (): void => {
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${protocol}://${location.host}/api/v1/ws`);
      socket.onopen = () => {
        const token = api.getAccessToken();
        if (token) socket?.send(JSON.stringify({ type: 'auth', token }));
      };
      socket.onmessage = (event) => {
        let data: { type?: string; message?: api.ChatMessage };
        try {
          data = JSON.parse(event.data as string) as typeof data;
        } catch {
          return;
        }
        if (data.type === 'auth_ok') {
          setWsConnected(true);
          retry = 0;
        }
        if (data.type === 'message' && data.message) {
          const message = data.message;
          setChats((previous) => {
            const index = previous.findIndex((chat) => chat.id === message.chatId);
            if (index === -1) {
              void loadChats();
              return previous;
            }
            const chat = previous[index]!;
            const updated: api.ChatSummary = {
              ...chat,
              lastMessage: {
                id: message.id,
                body: message.body,
                createdAt: message.createdAt,
                senderId: message.senderId,
              },
              updatedAt: message.createdAt,
            };
            return [updated, ...previous.filter((item) => item.id !== message.chatId)];
          });
          if (activeChatIdRef.current === message.chatId) {
            setMessages((previous) =>
              previous.some((item) => item.id === message.id) ? previous : [...previous, message],
            );
          }
        }
        if (data.type === 'chat') void loadChats();
      };
      socket.onclose = () => {
        setWsConnected(false);
        if (closed) return;
        const delay = Math.min(1000 * 2 ** retry, 10_000);
        retry += 1;
        timer = window.setTimeout(connect, delay);
      };
      socket.onerror = () => socket?.close();
    };

    connect();
    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      socket?.close();
    };
  }, [user?.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void api
        .searchUsers(searchQuery)
        .then(setSearchResults)
        .catch(() => setSearchResults([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  async function onAuthSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setAuthError('');
    setAuthBusy(true);
    try {
      if (authMode === 'login') {
        const result = await api.login(identifier, password);
        setUser(result.user);
      } else {
        const result = await api.register({
          username,
          displayName,
          email: email.trim() || undefined,
          phone: phone.trim() || undefined,
          password,
          locale: language,
        });
        setUser(result.user);
      }
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : t('error'));
    } finally {
      setAuthBusy(false);
    }
  }

  async function onLogout(): Promise<void> {
    try {
      await api.logout();
    } catch {
      // Local sign-out still clears the session state.
    }
    api.setAccessToken(null);
    setUser(null);
    setChats([]);
    setActiveChat(null);
    setMessages([]);
  }

  async function selectChat(chat: api.ChatSummary): Promise<void> {
    setActiveChat(chat);
    setMessages([]);
    try {
      setMessages(await api.listMessages(chat.id));
      setAppError('');
    } catch (error) {
      setAppError(error instanceof Error ? error.message : t('error'));
    }
  }

  async function startChat(targetUsername: string): Promise<void> {
    try {
      const chat = await api.openChat(targetUsername);
      setSearchQuery('');
      setSearchResults([]);
      await loadChats();
      await selectChat(chat);
    } catch (error) {
      setAppError(error instanceof Error ? error.message : t('error'));
    }
  }

  async function onSend(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (!activeChat || !draft.trim() || sending) return;
    const body = draft.trim();
    setDraft('');
    setSending(true);
    try {
      const message = await api.sendMessage(activeChat.id, body);
      setMessages((previous) =>
        previous.some((item) => item.id === message.id) ? previous : [...previous, message],
      );
      setChats((previous) => {
        const index = previous.findIndex((chat) => chat.id === activeChat.id);
        if (index === -1) return previous;
        const chat = previous[index]!;
        const updated: api.ChatSummary = {
          ...chat,
          lastMessage: {
            id: message.id,
            body: message.body,
            createdAt: message.createdAt,
            senderId: message.senderId,
          },
          updatedAt: message.createdAt,
        };
        return [updated, ...previous.filter((item) => item.id !== activeChat.id)];
      });
      setAppError('');
    } catch (error) {
      setDraft(body);
      setAppError(error instanceof Error ? error.message : t('error'));
    } finally {
      setSending(false);
    }
  }

  if (booting) {
    return (
      <div className="boot-screen">
        <div className="brand-mark large">N</div>
        <p>{t('loading')}</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <div className="auth-brand">
            <div className="brand-mark large">N</div>
            <div>
              <h1>{t('appName')}</h1>
              <p className="muted">{t('tagline')}</p>
            </div>
          </div>

          <div className="auth-tabs">
            <button
              type="button"
              className={authMode === 'login' ? 'active' : ''}
              onClick={() => {
                setAuthMode('login');
                setAuthError('');
              }}
            >
              {t('login')}
            </button>
            <button
              type="button"
              className={authMode === 'register' ? 'active' : ''}
              onClick={() => {
                setAuthMode('register');
                setAuthError('');
              }}
            >
              {t('register')}
            </button>
          </div>

          <form className="auth-form" onSubmit={(event) => void onAuthSubmit(event)}>
            {authMode === 'login' ? (
              <>
                <label>
                  {t('identifier')}
                  <input
                    value={identifier}
                    onChange={(event) => setIdentifier(event.target.value)}
                    autoComplete="username"
                    required
                  />
                </label>
                <label>
                  {t('password')}
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </label>
              </>
            ) : (
              <>
                <label>
                  {t('displayName')}
                  <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} required maxLength={60} />
                </label>
                <label>
                  {t('username')}
                  <input
                    value={username}
                    onChange={(event) => setUsername(event.target.value.toLowerCase())}
                    required
                    minLength={3}
                    maxLength={24}
                    pattern="[a-z0-9_]+"
                  />
                  <span className="hint">{t('usernameHint')}</span>
                </label>
                <div className="auth-row">
                  <label>
                    {t('email')} <span className="muted">({t('optional')})</span>
                    <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
                  </label>
                  <label>
                    {t('phone')} <span className="muted">({t('optional')})</span>
                    <input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} />
                  </label>
                </div>
                <span className="hint">{t('emailOrPhone')}</span>
                <label>
                  {t('password')}
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="new-password"
                    required
                    minLength={12}
                  />
                  <span className="hint">{t('passwordHint')}</span>
                </label>
              </>
            )}

            {authError && <div className="form-error">{authError}</div>}

            <button className="primary-button" type="submit" disabled={authBusy}>
              {authBusy ? t('loading') : authMode === 'login' ? t('signIn') : t('createAccount')}
            </button>
          </form>

          <div className="auth-footer">
            <span className="muted">{authMode === 'login' ? t('noAccount') : t('haveAccount')}</span>
            <button type="button" className="link-button" onClick={() => setAuthMode(authMode === 'login' ? 'register' : 'login')}>
              {authMode === 'login' ? t('register') : t('login')}
            </button>
          </div>

          <LanguageSelect language={language} onChange={setLanguage} label={t('language')} />
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${activeChat ? 'sidebar-hidden-mobile' : ''}`}>
        <div className="sidebar-top">
          <div className="brand-row">
            <div className="brand-mark">N</div>
            <div>
              <strong>{t('appName')}</strong>
              <div className="connection-state">
                <span className={`dot ${wsConnected ? 'dot-online' : 'dot-offline'}`} />
                {wsConnected ? t('connected') : t('connecting')}
              </div>
            </div>
          </div>
          <button type="button" className="icon-button" onClick={() => void onLogout()} title={t('logout')}>
            ⎋
          </button>
        </div>

        <div className="profile-row">
          <div className="avatar" style={{ background: user.avatarColor }}>
            {initials(user.displayName)}
          </div>
          <div className="profile-text">
            <strong>{user.displayName}</strong>
            <span className="muted">@{user.username}</span>
          </div>
        </div>

        <div className="search-box">
          <span aria-hidden="true">⌕</span>
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t('search')}
            aria-label={t('search')}
          />
        </div>

        {searchQuery.trim() ? (
          <div className="search-results">
            {searchResults.length === 0 ? (
              <p className="muted small">{t('noUsers')}</p>
            ) : (
              searchResults.map((result) => (
                <button key={result.id} type="button" className="user-result" onClick={() => void startChat(result.username)}>
                  <span className="avatar small-avatar" style={{ background: result.avatarColor }}>
                    {initials(result.displayName)}
                  </span>
                  <span>
                    <strong>{result.displayName}</strong>
                    <span className="muted">@{result.username}</span>
                  </span>
                </button>
              ))
            )}
          </div>
        ) : (
          <div className="chat-list">
            {chats.length === 0 ? (
              <p className="muted small empty-note">{t('noChats')}</p>
            ) : (
              chats.map((chat) => {
                const other = chat.otherUser;
                const active = chat.id === activeChat?.id;
                return (
                  <button
                    key={chat.id}
                    type="button"
                    className={`chat-item ${active ? 'chat-item-active' : ''}`}
                    onClick={() => void selectChat(chat)}
                  >
                    <span className="avatar" style={{ background: other?.avatarColor ?? '#5b8def' }}>
                      {initials(other?.displayName ?? chat.title ?? 'N')}
                    </span>
                    <span className="chat-item-body">
                      <span className="chat-item-head">
                        <strong>{other?.displayName ?? chat.title ?? 'Chat'}</strong>
                        <span className="muted small" dir="ltr">
                          {chat.lastMessage ? timeLabel(chat.lastMessage.createdAt) : ''}
                        </span>
                      </span>
                      <span className="chat-item-preview" dir="auto">
                        {chat.lastMessage?.body ?? t('newChat')}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}

        <div className="sidebar-footer">
          <LanguageSelect language={language} onChange={setLanguage} label={t('language')} compact />
        </div>
      </aside>

      <main className={`chat-panel ${activeChat ? 'chat-panel-active' : ''}`}>
        {activeChat ? (
          <>
            <header className="chat-header">
              <button type="button" className="back-button" onClick={() => setActiveChat(null)} aria-label="Back">
                ‹
              </button>
              <div className="avatar" style={{ background: activeChat.otherUser?.avatarColor ?? '#5b8def' }}>
                {initials(activeChat.otherUser?.displayName ?? 'N')}
              </div>
              <div>
                <strong>{activeChat.otherUser?.displayName ?? 'Chat'}</strong>
                <div className="muted small">@{activeChat.otherUser?.username ?? ''}</div>
              </div>
            </header>

            <div className="messages">
              {messages.map((message) => (
                <Bubble key={message.id} message={message} own={message.senderId === user.id} />
              ))}
              <div ref={messagesEndRef} />
            </div>

            {appError && <div className="form-error app-error">{appError}</div>}

            <form className="composer" onSubmit={(event) => void onSend(event)}>
              <input
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t('typeMessage')}
                aria-label={t('typeMessage')}
                maxLength={4000}
              />
              <button className="primary-button send-button" type="submit" disabled={!draft.trim() || sending}>
                {t('send')}
              </button>
            </form>
          </>
        ) : (
          <div className="empty-chat">
            <div className="brand-mark large">N</div>
            <h2>{t('chooseChat')}</h2>
            <p className="muted">{t('chooseChatHint')}</p>
          </div>
        )}
      </main>
    </div>
  );
}

function LanguageSelect({
  language,
  onChange,
  label,
  compact = false,
}: {
  language: Language;
  onChange: (language: Language) => void;
  label: string;
  compact?: boolean;
}): JSX.Element {
  return (
    <label className={`language-select ${compact ? 'compact' : ''}`}>
      <span className="sr-only">{label}</span>
      <select value={language} onChange={(event) => onChange(event.target.value as Language)}>
        {languages.map((item) => (
          <option key={item.code} value={item.code}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}
