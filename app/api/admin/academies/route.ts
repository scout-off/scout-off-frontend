import { NextRequest } from 'next/server';
import api from '@/lib/api';
import { requireAdminWallet } from '@/lib/adminAuth';
import { sanitizeTextInput } from '@/lib/inputValidation';
import { privateJson } from '@/lib/httpResponses';
import { getErrorMessage } from '@/lib/getErrorMessage';
import { upstreamStatus } from '@/lib/httpClient';
import { withRouteTelemetry } from '@/lib/telemetry';

// Academy name is a short label — cap at 100 characters.
const ACADEMY_NAME_MAX = 100;

async function handleGet(req: NextRequest) {
  const admin = requireAdminWallet(req);
  if (!admin) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const academies = await api.get('/academies').then((r) => r.data);
  return privateJson(academies);
}

async function handlePost(req: NextRequest) {
  const admin = requireAdminWallet(req);
  if (!admin) {
    return privateJson({ error: 'Unauthorized' }, { status: 401 });
  }

  const { name, ownerWallet } = await req.json().catch(() => ({}));
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof ownerWallet !== 'string' ||
    !ownerWallet.trim()
  ) {
    return privateJson(
      { error: 'name and ownerWallet are required' },
      { status: 400 },
    );
  }

  const sanitizedName = sanitizeTextInput(name);
  if (sanitizedName.length > ACADEMY_NAME_MAX) {
    return privateJson(
      { error: `name must be at most ${ACADEMY_NAME_MAX} characters` },
      { status: 400 },
    );
  }

  try {
    const academy = await api
      .post('/academies', {
        name: sanitizedName,
        ownerWallet,
        createdBy: admin,
      })
      .then((r) => r.data);
    return privateJson(academy, { status: 201 });
  } catch (err: unknown) {
    const status = upstreamStatus(err);
    const message = getErrorMessage(err, 'Failed to create academy');
    return privateJson({ error: message }, { status });
  }
}

export const GET = withRouteTelemetry(handleGet, '/api/admin/academies');
export const POST = withRouteTelemetry(handlePost, '/api/admin/academies');
