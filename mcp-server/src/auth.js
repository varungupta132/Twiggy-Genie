const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET missing in mcp-server');
  process.exit(1);
}

/**
 * Extract and verify bearer token from Authorization header.
 * Returns { userId } on success, throws on failure.
 */
function verifyBearerToken(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    const err = new Error('Missing or malformed Authorization header. Expected: Bearer <token>');
    err.statusCode = 401;
    throw err;
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    return payload;
  } catch (e) {
    const err = new Error('Invalid or expired bearer token');
    err.statusCode = 403;
    throw err;
  }
}

module.exports = { verifyBearerToken };
