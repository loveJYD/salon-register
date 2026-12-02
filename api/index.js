/* Vercel Serverless Function 入口 */
"use strict";

const { handleRequest } = require("../lib/app");

module.exports = (req, res) => {
  return handleRequest(req, res, { serveStatic: false });
};
