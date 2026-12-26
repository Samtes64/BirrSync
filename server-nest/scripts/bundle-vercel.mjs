// Bundles the compiled server into one file, bundle/server.js, for Vercel's Node runtime.
import { build } from 'esbuild';

await build({
  entryPoints: ['dist/vercel.js'],
  outfile: 'bundle/server.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  logLevel: 'warning',
  // CommonJS code inside an ES module bundle needs require / __dirname.
  banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);" },
  // Loaded by name at run time (database drivers and Nest's optional peers), so they cannot be bundled.
  external: [
    'pg', 'pg-native', 'pg-query-stream', 'better-sqlite3', 'sqlite3', 'mysql', 'mysql2', 'oracledb', 'mssql', 'mongodb', 'redis', 'ioredis', 'sql.js', 'react-native-sqlite-storage', '@sap/hana-client', 'hdb-pool', 'typeorm-aurora-data-api-driver', '@google-cloud/spanner', 'sqlite',
    '@nestjs/microservices', '@nestjs/websockets', '@nestjs/platform-socket.io', '@nestjs/platform-fastify', '@nestjs/mongoose', '@nestjs/sequelize', '@nestjs/graphql', '@nestjs/apollo',
    '@mikro-orm/core', '@mikro-orm/nestjs', '@prisma/client', 'sequelize', 'mongoose', 'class-validator', 'class-transformer', 'bufferutil', 'utf-8-validate', 'pino-pretty',
  ],
});
console.log('bundled bundle/server.js');
