import { NextResponse } from 'next/server';
import { registerUserSchema } from '@/lib/auth/schemas';
import { loginUser, registerUser } from '@/lib/auth/user.service';
import { handleAuthError, jsonSuccess, setAuthCookies } from '@/lib/auth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const parsed = registerUserSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { success: false, message: parsed.error.issues[0]?.message ?? 'Invalid input' },
        { status: 400 }
      );
    }

    const { name, email, password } = parsed.data;
    await registerUser(name, email, password);

    const deviceName = req.headers.get('user-agent') ?? undefined;
    const { user, accessToken, refreshToken } = await loginUser(email, password, deviceName);
    const response = jsonSuccess(user, 201, 'User registered successfully');
    return setAuthCookies(response as NextResponse, accessToken, refreshToken);
  } catch (error) {
    return handleAuthError(error);
  }
}
