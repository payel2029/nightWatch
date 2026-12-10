'use strict';
// One answered /decide request. The event and the response are stored as JSON text: their keys come from
// outside (and `facts` keys contain dots), which MongoDB field names do not always accept.
const mongoose = require('mongoose');

const DecisionSchema = new mongoose.Schema({
  sessionId: { type: String, default: null },
  seq: { type: Number, default: null },
  type: { type: String, default: null },
  ts: { type: String, default: null },
  httpStatus: { type: Number, required: true },
  outcome: { type: String, required: true },   // decision (APPROVE/HOLD/DECLINE/ACK) or error code
  reasonCodes: { type: [String], default: [] },
  matchedRules: { type: [String], default: [] },
  actions: { type: [String], default: [] },
  balanceAfter: { type: Number, default: null },
  latencyMs: { type: Number, default: 0 },
  eventJson: { type: String, default: null },
  responseJson: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
}, { versionKey: false });

DecisionSchema.index({ sessionId: 1, createdAt: 1 });
DecisionSchema.index({ createdAt: -1 });

module.exports = mongoose.models.Decision || mongoose.model('Decision', DecisionSchema);
