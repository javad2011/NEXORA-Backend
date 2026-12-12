export interface Me {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  phone: string | null;
  bio: string | null;
  locale: string;
  avatarColor: string;
}

export interface ChatUser {
  id: string;
  username: string;
  displayName: string;
  avatarColor: string;
}

export interface ChatSummary {
  id: string;
  type: string;
  title: string | null;
  otherUser: ChatUser | null;
  lastMessage: { id: string; body: string; createdAt: string; senderId: string } | null;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  senderId: string;
  clientMessageId: string;
  body: string;
  createdAt: string;
  sender: ChatUser;
}

interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: Me;
}

const API = '/api/v1';

let accessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export async function refreshAccessToken(): Promise<string | null> {
  const response = await fetch(`${API}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  if (!response.ok) {
    accessToken = null;
    return null;
  }
  const data = (await response.json()) as AuthResponse;
  accessToken = data.accessToken;
  return data.accessToken;
}

async function request<T>(path: string, options: RequestInit = {}, retry = true): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  if (accessToken) headers.set('authorization', `Bearer ${accessToken}`);

  const response = await fetch(API + path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (response.status === 401 && retry && (await refreshAccessToken())) {
    return request<T>(path, options, false);
  }

  const text = await response.text();
  const data = text ? (JSON.parse(text) as { error?: { message?: string } }) : null;
  if (!response.ok) {
    throw new Error(data?.error?.message ?? `Request failed (${response.status})`);
  }
  return data as T;
}

export async function register(input: {
  username: string;
  displayName: string;
  email?: string;
  phone?: string;
  password: string;
  locale: string;
}): Promise<AuthResponse> {
  const data = await request<AuthResponse>('/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  accessToken = data.accessToken;
  return data;
}

export async function login(identifier: string, password: string): Promise<AuthResponse> {
  const data = await request<AuthResponse>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
  accessToken = data.accessToken;
  return data;
}

export async function logout(): Promise<void> {
  await request('/auth/logout', { method: 'POST', body: '{}' });
  accessToken = null;
}

export async function me(): Promise<Me> {
  const data = await request<{ user: Me }>('/auth/me');
  return data.user;
}

export async function listChats(): Promise<ChatSummary[]> {
  const data = await request<{ chats: ChatSummary[] }>('/chats');
  return data.chats;
}

export async function openChat(username: string): Promise<ChatSummary> {
  const data = await request<{ chat: ChatSummary }>('/chats', {
    method: 'POST',
    body: JSON.stringify({ username }),
  });
  return data.chat;
}

export async function listMessages(chatId: string): Promise<ChatMessage[]> {
  const data = await request<{ messages: ChatMessage[] }>(`/chats/${chatId}/messages?limit=50`);
  return data.messages;
}

export async function sendMessage(chatId: string, body: string): Promise<ChatMessage> {
  const data = await request<{ message: ChatMessage }>(`/chats/${chatId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ clientMessageId: crypto.randomUUID(), body }),
  });
  return data.message;
}

export async function searchUsers(query: string): Promise<ChatUser[]> {
  if (!query.trim()) return [];
  const data = await request<{ users: ChatUser[] }>(`/users/search?q=${encodeURIComponent(query.trim())}`);
  return data.users;
}
