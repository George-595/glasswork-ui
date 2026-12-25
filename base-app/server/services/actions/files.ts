import { fileOutput } from '@glassyard/server/actions';
import { fileResult } from '@glassyard/server/http';
import { fileInput } from '@glassyard/server/schema';
import type { FilesService } from '../files.ts';
import { AVATAR_MAX_BYTES, IMAGE_TYPES } from '../files.ts';
import { type Action, defineAction } from './define.ts';

/* Files as actions: the avatar upload and the file download, so an agent can use them once the
   person allows it. The page keeps its URLs (`PUT /api/account/avatar`, `GET /api/files/:id`)
   and sends the avatar as the raw body; over MCP the file is base64 in the input. The upload
   limit and the who-may-read rule stay in the files service. */
export function fileActions(deps: { files: FilesService }): Action[] {
  const { files } = deps;
  return [
    defineAction({
      name: 'set_avatar',
      title: 'Set the profile picture',
      description: 'Replace the person’s own profile picture with a PNG, JPEG or WebP image.',
      effect: 'write',
      role: 'viewer',
      idempotent: true,
      http: { method: 'PUT', path: '/api/account/avatar', body: 'raw' },
      input: {
        type: 'object',
        properties: {
          file: fileInput({
            maxBytes: AVATAR_MAX_BYTES,
            types: IMAGE_TYPES,
            description: 'The image, base64 encoded.',
          }),
        },
        required: ['file'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          avatarUrl: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: '`/api/files/<id>`',
          },
        },
        required: ['avatarUrl'],
        additionalProperties: false,
      },
      run: async (ctx, i) => {
        const avatarUrl = await files.uploadAvatar(
          ctx.user,
          {
            contentType: i.file.type,
            contentLength: i.file.size,
            body: (async function* () {
              yield i.file.bytes;
            })(),
          },
          ctx.ip,
        );
        return { avatarUrl };
      },
      forModel: () => 'The profile picture was changed.',
    }),
    defineAction({
      name: 'get_file',
      title: 'Read a stored file',
      description:
        'A file the person may read: an avatar, or one of their own attachments. Small files come back inline.',
      effect: 'read',
      role: 'viewer',
      grant: 'always',
      http: { method: 'GET', path: '/api/files/:id' },
      input: {
        type: 'object',
        properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
        required: ['id'],
        additionalProperties: false,
      },
      // the stored file as it was uploaded, whatever its type
      output: fileOutput(),
      run: async (ctx, i) => {
        const { file, open } = await files.open(ctx.user, i.id);
        return fileResult({
          open,
          name: file.originalName,
          type: file.contentType,
          size: file.sizeBytes,
          sha256: file.sha256,
        });
      },
    }),
  ];
}
