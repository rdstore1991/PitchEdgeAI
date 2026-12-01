import type { Response } from 'express';

export interface ValidationFieldError {
  field: string;
  message: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  errors?: ValidationFieldError[];
}

/**
 * Sends an RFC 9457 Problem Details JSON response.
 */
export function sendProblem(
  res: Response,
  status: number,
  title: string,
  detail?: string,
  instance?: string,
  errors?: ValidationFieldError[]
): Response {
  const body: ProblemDetails = {
    type: `https://httpstatuses.com/${status}`,
    title,
    status,
    ...(detail ? { detail } : {}),
    ...(instance ? { instance } : {}),
    ...(errors && errors.length > 0 ? { errors } : {}),
  };

  return res.status(status).type('application/problem+json').json(body);
}
