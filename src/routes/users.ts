import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { sendProblem, type ValidationFieldError } from '../utils/problemDetails.ts';

export type UserRole = 'member' | 'admin';
export type UserStatus = 'active' | 'pending' | 'suspended';

export interface User {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  favoriteTeams: string[];
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  updatedAt: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USER_ID_REGEX = /^usr_[a-zA-Z0-9]+$/;
const VALID_ROLES: ReadonlySet<UserRole> = new Set(['member', 'admin']);
const VALID_STATUSES: ReadonlySet<UserStatus> = new Set([
  'active',
  'pending',
  'suspended',
]);

// In-memory store for scaffolded User Service
const usersStore = new Map<string, User>();
const idempotencyStore = new Map<string, User>();

// Seed one default user so /api/v1/users and /api/v1/users/me work immediately
const defaultNow = new Date().toISOString();
usersStore.set('usr_01J9X7K2M4N6P8Q0R2S4T6V8W0', {
  id: 'usr_01J9X7K2M4N6P8Q0R2S4T6V8W0',
  email: 'ada@pitchedge.ai',
  displayName: 'Ada Lovelace',
  avatarUrl: null,
  favoriteTeams: ['India', 'Australia'],
  role: 'admin',
  status: 'active',
  createdAt: defaultNow,
  updatedAt: defaultNow,
});

function generateUserId(): string {
  return `usr_${crypto.randomBytes(12).toString('hex')}`;
}

function findUserByEmail(email: string): User | undefined {
  const normalized = email.trim().toLowerCase();
  for (const user of usersStore.values()) {
    if (user.email.toLowerCase() === normalized) {
      return user;
    }
  }
  return undefined;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export const usersRouter = Router();

// GET /api/v1/users — List users with cursor pagination & status filter
usersRouter.get('/', (req: Request, res: Response) => {
  const rawLimit = req.query.limit;
  let limit = 20;
  if (rawLimit !== undefined) {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      return sendProblem(
        res,
        422,
        'Validation Failed',
        'Query parameter "limit" must be an integer between 1 and 100.',
        req.originalUrl,
        [{ field: 'limit', message: 'Must be an integer between 1 and 100' }]
      );
    }
    limit = parsed;
  }

  const statusFilter =
    typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
  if (statusFilter && !VALID_STATUSES.has(statusFilter as UserStatus)) {
    return sendProblem(
      res,
      422,
      'Validation Failed',
      'Invalid status filter.',
      req.originalUrl,
      [{ field: 'status', message: 'Must be one of: active, pending, suspended' }]
    );
  }

  const cursor =
    typeof req.query.cursor === 'string' && req.query.cursor.trim()
      ? req.query.cursor.trim()
      : undefined;

  let list = Array.from(usersStore.values());
  if (statusFilter) {
    list = list.filter((u) => u.status === statusFilter);
  }

  let startIndex = 0;
  if (cursor) {
    const idx = list.findIndex((u) => u.id === cursor);
    if (idx === -1) {
      return sendProblem(
        res,
        422,
        'Validation Failed',
        'Invalid pagination cursor.',
        req.originalUrl,
        [{ field: 'cursor', message: 'Cursor does not match any record' }]
      );
    }
    startIndex = idx + 1;
  }

  const slice = list.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + limit < list.length;
  const nextCursor = hasMore && slice.length > 0 ? slice[slice.length - 1].id : null;

  return res.json({
    data: slice,
    pagination: {
      hasMore,
      nextCursor,
    },
  });
});

// POST /api/v1/users — Create a new user (with Idempotency-Key support)
usersRouter.post('/', (req: Request, res: Response) => {
  const idempotencyKey = req.header('Idempotency-Key')?.trim();
  if (idempotencyKey && idempotencyStore.has(idempotencyKey)) {
    const existing = idempotencyStore.get(idempotencyKey)!;
    return res
      .status(201)
      .location(`/api/v1/users/${existing.id}`)
      .json(existing);
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const errors: ValidationFieldError[] = [];

  const email = typeof body.email === 'string' ? body.email.trim() : '';
  if (!email || !EMAIL_REGEX.test(email)) {
    errors.push({ field: 'email', message: 'Must be a valid email address' });
  }

  const displayName =
    typeof body.displayName === 'string' ? body.displayName.trim() : '';
  if (!displayName || displayName.length > 100) {
    errors.push({
      field: 'displayName',
      message: 'Must be a non-empty string up to 100 characters',
    });
  }

  const role: UserRole =
    body.role === undefined ? 'member' : (body.role as UserRole);
  if (body.role !== undefined && !VALID_ROLES.has(role)) {
    errors.push({ field: 'role', message: 'Must be "member" or "admin"' });
  }

  let favoriteTeams: string[] = [];
  if (body.favoriteTeams !== undefined) {
    if (
      !Array.isArray(body.favoriteTeams) ||
      body.favoriteTeams.some((t) => typeof t !== 'string' || !t.trim())
    ) {
      errors.push({
        field: 'favoriteTeams',
        message: 'Must be an array of non-empty team name strings',
      });
    } else {
      favoriteTeams = body.favoriteTeams.map((t) => t.trim());
    }
  }

  if (errors.length > 0) {
    return sendProblem(
      res,
      422,
      'Validation Failed',
      'One or more request fields are invalid.',
      req.originalUrl,
      errors
    );
  }

  if (findUserByEmail(email)) {
    return sendProblem(
      res,
      409,
      'Conflict',
      `A user with email "${email}" already exists.`,
      req.originalUrl
    );
  }

  const now = new Date().toISOString();
  const user: User = {
    id: generateUserId(),
    email,
    displayName,
    avatarUrl: null,
    favoriteTeams,
    role,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };

  usersStore.set(user.id, user);
  if (idempotencyKey) {
    idempotencyStore.set(idempotencyKey, user);
  }

  return res.status(201).location(`/api/v1/users/${user.id}`).json(user);
});

// GET /api/v1/users/me — Get current user profile
usersRouter.get('/me', (req: Request, res: Response) => {
  const requestedId =
    req.header('x-user-id')?.trim() || 'usr_01J9X7K2M4N6P8Q0R2S4T6V8W0';
  const user = usersStore.get(requestedId);
  if (!user) {
    return sendProblem(
      res,
      404,
      'Not Found',
      'Authenticated user profile was not found.',
      req.originalUrl
    );
  }
  return res.json(user);
});

function findUserOrSendError(
  userId: string,
  req: Request,
  res: Response
): User | null {
  if (!USER_ID_REGEX.test(userId)) {
    sendProblem(
      res,
      422,
      'Validation Failed',
      'Invalid userId format. Expected "usr_<alphanumeric>".',
      req.originalUrl,
      [{ field: 'userId', message: 'Must match ^usr_[a-zA-Z0-9]+$' }]
    );
    return null;
  }

  const user = usersStore.get(userId);
  if (!user) {
    sendProblem(
      res,
      404,
      'Not Found',
      `User "${userId}" was not found.`,
      req.originalUrl
    );
    return null;
  }

  return user;
}

// GET /api/v1/users/:userId — Get user by ID
usersRouter.get('/:userId', (req: Request, res: Response) => {
  const user = findUserOrSendError(req.params.userId, req, res);
  if (!user) return;
  return res.json(user);
});

// PATCH /api/v1/users/:userId — Partially update user fields
usersRouter.patch('/:userId', (req: Request, res: Response) => {
  const { userId } = req.params;
  const user = findUserOrSendError(userId, req, res);
  if (!user) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const errors: ValidationFieldError[] = [];

  if (body.displayName !== undefined) {
    if (
      typeof body.displayName !== 'string' ||
      !body.displayName.trim() ||
      body.displayName.trim().length > 100
    ) {
      errors.push({
        field: 'displayName',
        message: 'Must be a non-empty string up to 100 characters',
      });
    }
  }

  if (body.avatarUrl !== undefined && body.avatarUrl !== null) {
    if (typeof body.avatarUrl !== 'string' || !isValidHttpUrl(body.avatarUrl)) {
      errors.push({
        field: 'avatarUrl',
        message: 'Must be a valid http/https URL or null',
      });
    }
  }

  if (body.status !== undefined) {
    if (
      typeof body.status !== 'string' ||
      !VALID_STATUSES.has(body.status as UserStatus)
    ) {
      errors.push({
        field: 'status',
        message: 'Must be one of: active, pending, suspended',
      });
    }
  }

  if (body.favoriteTeams !== undefined) {
    if (
      !Array.isArray(body.favoriteTeams) ||
      body.favoriteTeams.some((t) => typeof t !== 'string' || !t.trim())
    ) {
      errors.push({
        field: 'favoriteTeams',
        message: 'Must be an array of non-empty team name strings',
      });
    }
  }

  if (errors.length > 0) {
    return sendProblem(
      res,
      422,
      'Validation Failed',
      'One or more request fields are invalid.',
      req.originalUrl,
      errors
    );
  }

  const updated: User = {
    ...user,
    ...(body.displayName !== undefined
      ? { displayName: (body.displayName as string).trim() }
      : {}),
    ...(body.avatarUrl !== undefined
      ? { avatarUrl: body.avatarUrl as string | null }
      : {}),
    ...(body.status !== undefined ? { status: body.status as UserStatus } : {}),
    ...(body.favoriteTeams !== undefined
      ? {
          favoriteTeams: (body.favoriteTeams as string[]).map((t) => t.trim()),
        }
      : {}),
    updatedAt: new Date().toISOString(),
  };

  usersStore.set(userId, updated);
  return res.json(updated);
});

// DELETE /api/v1/users/:userId — Soft-deactivate user
usersRouter.delete('/:userId', (req: Request, res: Response) => {
  const { userId } = req.params;
  const user = findUserOrSendError(userId, req, res);
  if (!user) return;

  usersStore.set(userId, {
    ...user,
    status: 'suspended',
    updatedAt: new Date().toISOString(),
  });

  return res.status(204).send();
});
