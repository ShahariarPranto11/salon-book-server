export class AppError extends Error {
  constructor(message, statusCode = 500, details = undefined) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function errorHandler(err, _req, res, _next) {
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || "Internal Server Error";
  let details = err.details;

  // Handle malformed JSON request bodies
  if (err instanceof SyntaxError && statusCode === 400 && "body" in err) {
    statusCode = 400;
    message = "Invalid JSON payload.";
  }

  // Handle MongoDB duplicate key errors (e.g., duplicate slot or stripeSessionId)
  if (err?.code === 11000) {
    statusCode = 409;
    message = "A conflicting record already exists.";
  }

  // Handle invalid MongoDB ObjectId / BSON errors
  if (err?.name === "BSONError") {
    statusCode = 400;
    message = "Invalid resource identifier.";
  }

  // Handle CORS origin rejections
  if (err?.message === "CORS origin not allowed") {
    statusCode = 403;
    message = "Origin not allowed by CORS policy.";
  }

  if (statusCode >= 500) {
    console.error("[Server Error]", err);
    if (process.env.NODE_ENV === "production") {
      message = "Internal Server Error";
      details = undefined;
    }
  }

  const payload = {
    success: false,
    message,
  };

  if (details !== undefined) {
    payload.details = details;
  }

  res.status(statusCode).json(payload);
}
