/* Password hashing with Node's built-in scrypt. The code lives in `@apps/server/auth`; this file
   keeps the template's import path. */
export { burnPasswordCheck, hashPassword, verifyPassword } from '@apps/server/auth';
