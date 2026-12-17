import { getCollection } from '../db/mongo.js';
import { ObjectId } from 'mongodb';

const buildItemQuery = (id, userId) => {
  const idMatches = [id];
  if (id && ObjectId.isValid(id)) {
    try { idMatches.push(new ObjectId(id)); } catch (e) {}
  }
  
  const userMatches = [userId];
  if (userId) {
    userMatches.push(userId.toString());
    if (ObjectId.isValid(userId)) {
      try { userMatches.push(new ObjectId(userId)); } catch (e) {}
    }
  }

  return {
    _id: { $in: idMatches },
    createdBy: { $in: userMatches }
  };
};

export const createItem = async (req, res) => {
  const { name, data } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Item category name is required' });
  }

  try {
    const items = getCollection('items');

    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    // Duplicate prevention for clients
    if (name === 'client' && data) {
      const gstin = data.gstProfile?.gstin ? data.gstProfile.gstin.trim().toUpperCase() : null;
      if (gstin && gstin.length === 15) {
        const existing = await items.findOne({
          name: 'client',
          'data.gstProfile.gstin': { $regex: new RegExp(`^${gstin}$`, 'i') },
          createdBy: { $in: userMatches }
        });
        if (existing) {
          return res.status(409).json({
            error: `Client with GSTIN "${gstin}" already exists (${existing.data?.tradeName || existing.data?.legalName}).`,
            existingClient: existing.data,
            existingId: existing._id
          });
        }
      }
    }

    // Idempotent duplicate protection for GST Notice / Appeal records sharing the exact same Reference No on same client + category
    if (name === 'litigation' && data && (data.category === 'Notice' || data.category === 'Appeal')) {
      const refRaw = String(data.referenceNo || '').trim();
      const clientIdStr = String(data.clientId || '').trim();
      if (
        refRaw.length >= 5 &&
        clientIdStr &&
        !/^(?:NA|NIL|NONE|PENDING)$/i.test(refRaw)
      ) {
        const escRef = refRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const existingLit = await items.findOne({
          name: 'litigation',
          'data.clientId': clientIdStr,
          'data.category': data.category,
          'data.referenceNo': { $regex: new RegExp(`^${escRef}$`, 'i') },
          createdBy: { $in: userMatches }
        });
        if (existingLit) {
          const mergedData = {
            ...(existingLit.data || {}),
            ...data,
          };
          const updatedDoc = await items.findOneAndUpdate(
            { _id: existingLit._id },
            { $set: { data: mergedData, updatedAt: new Date() } },
            { returnDocument: 'after', returnOriginal: false }
          );
          const resultDoc = updatedDoc?.value || updatedDoc || { ...existingLit, data: mergedData, updatedAt: new Date() };
          const io = req.app.get('io');
          if (io) {
            io.emit('db_item_change', { type: 'update', data: resultDoc, id: existingLit._id, timestamp: new Date() });
          }
          return res.status(200).json(resultDoc);
        }
      }
    }

    const newItem = {
      name, // e.g., 'client', 'litigation', 'invoice'
      data: data || {},
      createdBy: req.user._id,
      creatorName: req.user.username,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    let result = await items.insertOne(newItem);
    
    const insertedId = result.insertedId || (result.value && result.value._id) || result._id || newItem._id;
    const finalItem = (result && result.value) ? result.value : { ...newItem, _id: insertedId };

    const io = req.app.get('io');
    if (io) {
      io.emit('db_item_change', { type: 'insert', data: finalItem, id: insertedId, timestamp: new Date() });
    }
    res.status(201).json(finalItem);

  } catch (err) {
    console.error('Create Item Error:', err);
    res.status(500).json({ error: 'Failed to archive record in vault: ' + (err.message || err) });
  }
};

export const getItems = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const query = { createdBy: { $in: userMatches } };

    const nameParam = req.query.name || req.query.category;
    if (nameParam) {
      query.name = nameParam;
    }

    if (req.query.search) {
      const searchRegex = new RegExp(req.query.search, 'i');
      query.$or = [
        { name: searchRegex },
        { 'data.name': searchRegex },
        { 'data.clientName': searchRegex },
        { 'data.clientTradeName': searchRegex },
        { 'data.invoiceNo': searchRegex },
        { 'data.firmName': searchRegex },
        { 'data.gstin': searchRegex },
        { 'data.tradeName': searchRegex }
      ];
    }

    const itemsColl = getCollection('items');

    const page = parseInt(req.query.page, 10);
    const limit = parseInt(req.query.limit, 10);

    if (!isNaN(page) && !isNaN(limit) && page > 0 && limit > 0) {
      const total = await itemsColl.countDocuments(query);
      const skip = (page - 1) * limit;
      const items = await itemsColl
        .find(query)
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray();

      res.set('X-Total-Count', total.toString());
      return res.json({
        items,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      });
    }

    const items = await itemsColl
      .find(query)
      .sort({ updatedAt: -1 })
      .toArray();

    res.set('X-Total-Count', items.length.toString());
    res.json(items);
  } catch (err) {
    console.error('Get Items Error:', err);
    res.status(500).json({ error: 'Failed to retrieve vault records' });
  }
};

export const updateItem = async (req, res) => {
  const { id } = req.params;
  const { name, data } = req.body;

  try {
    const items = getCollection('items');
    const query = buildItemQuery(id, req.user._id);
    let result = await items.findOneAndUpdate(
      query,
      { 
        $set: { 
          name, 
          data, 
          updatedAt: new Date() 
        } 
      },
      { returnDocument: 'after' }
    );

    if (!result) {
      return res.status(404).json({ error: 'Record not found or unauthorized' });
    }

    const updatedData = (result && result.value) ? result.value : result;
    const io = req.app.get('io');
    if (io) {
      io.emit('db_item_change', { type: 'update', data: updatedData, id: id, timestamp: new Date() });
    }
    res.json(updatedData);

  } catch (err) {
    console.error('Update Item Error:', err);
    res.status(500).json({ error: 'Failed to update vault record' });
  }
};

export const deleteItem = async (req, res) => {
  const { id } = req.params;

  try {
    const items = getCollection('items');
    const query = buildItemQuery(id, req.user._id);
    const result = await items.deleteOne(query);

    if (result.deletedCount === 0) {
      return res.status(404).json({ error: 'Record not found or unauthorized' });
    }

    const io = req.app.get('io');
    if (io) {
      io.emit('db_item_change', { type: 'delete', id: id, timestamp: new Date() });
    }
    res.json({ message: 'Record permanently removed from vault' });

  } catch (err) {
    console.error('Delete Item Error:', err);
    res.status(500).json({ error: 'Failed to delete vault record' });
  }
};

export const patchAppData = async (req, res) => {
  const { key } = req.params;
  const { updates } = req.body; // e.g. { "data.2023_April.client1.r1": true }
  
  try {
    const items = getCollection('items');
    
    // Check if the item exists
    const existing = await items.findOne({ name: 'app_data_' + key, createdBy: req.user._id });
    
    let result;
    if (existing) {
      result = await items.findOneAndUpdate(
        { _id: existing._id },
        { 
          $set: { ...updates, updatedAt: new Date() }
        },
        { returnDocument: 'after' }
      );
    } else {
      // Upsert
      result = await items.findOneAndUpdate(
        { name: 'app_data_' + key, createdBy: req.user._id },
        { 
          $set: { ...updates, updatedAt: new Date() },
          $setOnInsert: { name: 'app_data_' + key, createdBy: req.user._id, creatorName: req.user.username, createdAt: new Date() }
        },
        { returnDocument: 'after', upsert: true }
      );
    }

    
    // Unwrap the result if it's nested
    if (result && result.value) {
      result = result.value;
    }
    const io = req.app.get('io');
    if (io) {
      io.emit('db_item_change', { type: 'update', data: result, id: result._id, timestamp: new Date() });
    }
    
    res.json(result);
  } catch (err) {
    console.error('Patch AppData Error:', err);
    res.status(500).json({ error: 'Failed to patch app data' });
  }
};

export const getDashboardSummaryData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const tribunalColl = getCollection('tribunal_records');
    const highcourtColl = getCollection('highcourt_records');

    const appDataKeys = [
      'clientify_monthly_filing_v3',
      'clientify_quarterly_filing_v3',
      'clientify_composition_filing_v3',
      'clientify_gstr4_filing_v1',
      'clientify_gstr9_filing_data_v2',
      'clientify_itr_filing_data_v2',
      'clientify_audit_fin_data_v3',
      'clientify_gstr9_watchlist_v2'
    ];
    const appDataNames = appDataKeys.map(k => 'app_data_' + k);
    const categoryNames = ['client', 'litigation', 'invoice', 'work', 'gstReg', 'foodLic', 'msme', 'payment'];

    const query = {
      createdBy: { $in: userMatches },
      name: { $in: [...categoryNames, ...appDataNames] }
    };

    const [rawItems, rawTribunal, rawHighCourt] = await Promise.all([
      itemsColl.find(query).toArray(),
      tribunalColl ? tribunalColl.find({ createdBy: { $in: userMatches } }).toArray() : [],
      highcourtColl ? highcourtColl.find({ createdBy: { $in: userMatches } }).toArray() : []
    ]);

    const tribunalRecords = (rawTribunal || []).map(t => ({ ...t, id: t._id, category: t.category || 'Tribunal' }));
    const highcourtRecords = (rawHighCourt || []).map(h => ({ ...h, id: h._id, category: h.category || 'HighCourt' }));

    const summary = {
      clients: [],
      litigation: [],
      invoices: [],
      work: [],
      gstReg: [],
      foodLic: [],
      msme: [],
      payments: []
    };
    const filingDataCache = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') summary.clients.push(transformed);
      else if (item.name === 'litigation') {
        if (transformed.category === 'Tribunal' && tribunalRecords.length > 0) {
          const isDup = tribunalRecords.some(t => 
            String(t.id) === String(transformed.id) ||
            (t.clientName && t.clientName.trim().toLowerCase() === (transformed.clientName||'').trim().toLowerCase() &&
             (t.noticeNo === transformed.noticeNo || t.orderNo === transformed.orderNo || t.replyReferenceNo === transformed.replyReferenceNo || t.hearingDate === transformed.hearingDate))
          );
          if (isDup) continue;
        }
        if (transformed.category === 'HighCourt' && highcourtRecords.length > 0) {
          const isDup = highcourtRecords.some(h => 
            String(h.id) === String(transformed.id) ||
            (h.clientName && h.clientName.trim().toLowerCase() === (transformed.clientName||'').trim().toLowerCase() &&
             (h.noticeNo === transformed.noticeNo || h.orderNo === transformed.orderNo || h.replyReferenceNo === transformed.replyReferenceNo || h.hearingDate === transformed.hearingDate))
          );
          if (isDup) continue;
        }
        summary.litigation.push(transformed);
      }
      else if (item.name === 'invoice') summary.invoices.push(transformed);
      else if (item.name === 'work') summary.work.push(transformed);
      else if (item.name === 'gstReg') summary.gstReg.push(transformed);
      else if (item.name === 'foodLic') summary.foodLic.push(transformed);
      else if (item.name === 'msme') summary.msme.push(transformed);
      else if (item.name === 'payment') summary.payments.push(transformed);
      else if (item.name.startsWith('app_data_')) {
        const key = item.name.replace('app_data_', '');
        filingDataCache[key] = item.data || {};
      }
    }

    const existingLitIds = new Set(summary.litigation.map(l => String(l.id)));
    for (const t of tribunalRecords) {
      if (!existingLitIds.has(String(t.id))) {
        summary.litigation.push(t);
      }
    }
    for (const h of highcourtRecords) {
      if (!existingLitIds.has(String(h.id))) {
        summary.litigation.push(h);
      }
    }

    res.json({ summary, filingDataCache });
  } catch (err) {
    console.error('Get Dashboard Summary Error:', err);
    res.status(500).json({ error: 'Failed to retrieve dashboard summary data' });
  }
};

export const getMonthlyFilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_monthly_filing_v3',
      'app_data_clientify_monthly_due_dates_v1'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let filingData = {};
    let dueDates = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        const gp = transformed.gstProfile || {};
        const regType = gp.regType || gp.registrationType || 'Regular';
        const filingFreq = gp.filingFreq || gp.filingFrequency || 'Monthly';
        const history = gp.filingHistory || [];
        const matchesHistory = Array.isArray(history) && history.some(h => (h.regType === 'Regular' || !h.regType) && (h.filingFreq === 'Monthly' || !h.filingFreq));
        if ((regType === 'Regular' && filingFreq === 'Monthly') || matchesHistory) {
          clients.push(transformed);
        }
      } else if (item.name === 'app_data_clientify_monthly_filing_v3') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_monthly_due_dates_v1') {
        dueDates = item.data || {};
      }
    }

    res.json({ clients, filingData, dueDates });
  } catch (err) {
    console.error('Get Monthly Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve monthly filing data' });
  }
};

export const getQuarterlyFilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_quarterly_filing_v3',
      'app_data_clientify_quarterly_due_dates_v1'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let filingData = {};
    let dueDates = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        const gp = transformed.gstProfile || {};
        const regType = gp.regType || gp.registrationType || 'Regular';
        const filingFreq = gp.filingFreq || gp.filingFrequency;
        const history = gp.filingHistory || [];
        const matchesHistory = Array.isArray(history) && history.some(h => (h.regType === 'Regular' || !h.regType) && h.filingFreq === 'Quarterly');
        if ((regType === 'Regular' && filingFreq === 'Quarterly') || matchesHistory) {
          clients.push(transformed);
        }
      } else if (item.name === 'app_data_clientify_quarterly_filing_v3') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_quarterly_due_dates_v1') {
        dueDates = item.data || {};
      }
    }

    res.json({ clients, filingData, dueDates });
  } catch (err) {
    console.error('Get Quarterly Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve quarterly filing data' });
  }
};

export const getCompositionFilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_composition_filing_v3',
      'app_data_clientify_composition_due_dates_v1'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let filingData = {};
    let dueDates = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        const gp = transformed.gstProfile || {};
        const regType = gp.regType || gp.registrationType || gp.taxpayerType;
        const history = gp.filingHistory || [];
        const matchesHistory = Array.isArray(history) && history.some(h => h.regType === 'Composition');
        if (regType === 'Composition' || matchesHistory) {
          clients.push(transformed);
        }
      } else if (item.name === 'app_data_clientify_composition_filing_v3') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_composition_due_dates_v1') {
        dueDates = item.data || {};
      }
    }

    res.json({ clients, filingData, dueDates });
  } catch (err) {
    console.error('Get Composition Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve composition filing data' });
  }
};

export const getGSTR4FilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_gstr4_filing_v1',
      'app_data_clientify_gstr4_due_dates_v1',
      'app_data_clientify_composition_filing_v3'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let filingData = {};
    let dueDates = {};
    let cmp08Data = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        const gp = transformed.gstProfile || {};
        const regType = gp.regType || gp.registrationType || gp.taxpayerType;
        const history = gp.filingHistory || [];
        const matchesHistory = Array.isArray(history) && history.some(h => h.regType === 'Composition');
        if (regType === 'Composition' || matchesHistory) {
          clients.push(transformed);
        }
      } else if (item.name === 'app_data_clientify_gstr4_filing_v1') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_gstr4_due_dates_v1') {
        dueDates = item.data || {};
      } else if (item.name === 'app_data_clientify_composition_filing_v3') {
        cmp08Data = item.data || {};
      }
    }

    res.json({ clients, filingData, dueDates, cmp08Data });
  } catch (err) {
    console.error('Get GSTR-4 Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GSTR-4 filing data' });
  }
};

export const getGSTR9FilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_gstr9_watchlist_v2',
      'app_data_clientify_gstr9_config_v2',
      'app_data_clientify_gstr9_filing_data_v2',
      'app_data_clientify_gstr9_due_dates_v2'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let watchlist = {};
    let config = {};
    let filingData = {};
    let dueDates = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        clients.push(transformed);
      } else if (item.name === 'app_data_clientify_gstr9_watchlist_v2') {
        watchlist = item.data || {};
      } else if (item.name === 'app_data_clientify_gstr9_config_v2') {
        config = item.data || {};
      } else if (item.name === 'app_data_clientify_gstr9_filing_data_v2') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_gstr9_due_dates_v2') {
        dueDates = item.data || {};
      }
    }

    res.json({ clients, watchlist, config, filingData, dueDates });
  } catch (err) {
    console.error('Get GSTR-9 Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GSTR-9 filing data' });
  }
};

export const getITRReturnFilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_itr_filing_data_v2',
      'app_data_clientify_itr_due_dates_v1'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let filingData = {};
    let dueDates = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        if (transformed.itProfile && (transformed.status === 'Active' || transformed.status === 'Active Filing')) {
          clients.push(transformed);
        }
      } else if (item.name === 'app_data_clientify_itr_filing_data_v2') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_itr_due_dates_v1') {
        dueDates = item.data || {};
      }
    }

    res.json({ clients, filingData, dueDates });
  } catch (err) {
    console.error('Get ITR Return Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve ITR return filing data' });
  }
};

export const getTaxAuditFilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const appDataNames = [
      'app_data_clientify_audit_watchlist_v3',
      'app_data_clientify_audit_fin_data_v3',
      'app_data_clientify_audit_due_dates_v1'
    ];

    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', ...appDataNames] }
    }).toArray();

    const clients = [];
    let watchlist = {};
    let filingData = {};
    let dueDates = {};

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        clients.push(transformed);
      } else if (item.name === 'app_data_clientify_audit_watchlist_v3') {
        watchlist = item.data || {};
      } else if (item.name === 'app_data_clientify_audit_fin_data_v3') {
        filingData = item.data || {};
      } else if (item.name === 'app_data_clientify_audit_due_dates_v1') {
        dueDates = item.data || {};
      }
    }

    res.json({ clients, watchlist, filingData, dueDates });
  } catch (err) {
    console.error('Get Tax Audit Filing Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve Tax Audit filing data' });
  }
};

export const getLitigationFilingData = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: { $in: ['client', 'litigation'] }
    }).toArray();

    const clients = [];
    const litigation = [];

    for (const item of rawItems) {
      const transformed = {
        ...item.data,
        id: item._id,
        createdAt: item.createdAt
      };

      if (item.name === 'client') {
        clients.push(transformed);
      } else if (item.name === 'litigation') {
        litigation.push(transformed);
      }
    }

    res.json({ clients, litigation });
  } catch (err) {
    console.error('Get Litigation Data Error:', err);
    res.status(500).json({ error: 'Failed to retrieve litigation data' });
  }
};

export const getMessengerClientsAll = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: 'client'
    }).toArray();

    const clients = rawItems.map(item => ({
      ...item.data,
      id: item._id,
      createdAt: item.createdAt
    }));

    res.json(clients);
  } catch (err) {
    console.error('Get Messenger Clients All Error:', err);
    res.status(500).json({ error: 'Failed to retrieve clients' });
  }
};

export const getMessengerClientsGst = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: 'client',
      $or: [
        { 'data.gstProfile.gstin': { $exists: true, $ne: '' } },
        { 'data.services': 'GST' },
        { 'data.gstProfile.regType': { $exists: true, $ne: '' } }
      ]
    }).toArray();

    const clients = rawItems.map(item => ({
      ...item.data,
      id: item._id,
      createdAt: item.createdAt
    }));

    res.json(clients);
  } catch (err) {
    console.error('Get Messenger Clients Gst Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST clients' });
  }
};

export const getMessengerClientsItr = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: 'client',
      $or: [
        { 'data.itProfile.pan': { $exists: true, $ne: '' } },
        { 'data.services': 'IT' },
        { 'data.services': 'ITR' },
        { 'data.itProfile.fileType': { $exists: true, $ne: '' } }
      ]
    }).toArray();

    const clients = rawItems.map(item => ({
      ...item.data,
      id: item._id,
      createdAt: item.createdAt
    }));

    res.json(clients);
  } catch (err) {
    console.error('Get Messenger Clients Itr Error:', err);
    res.status(500).json({ error: 'Failed to retrieve ITR clients' });
  }
};

export const getMessengerClientsAudit = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: 'client',
      $or: [
        { 'data.itProfile.auditApplicable': true },
        { 'data.itProfile.advisoryWork.taxAudit': true },
        { 'data.services': 'Audit' },
        { 'data.itProfile.fileType': { $regex: /audit/i } }
      ]
    }).toArray();

    const clients = rawItems.map(item => ({
      ...item.data,
      id: item._id,
      createdAt: item.createdAt
    }));

    res.json(clients);
  } catch (err) {
    console.error('Get Messenger Clients Audit Error:', err);
    res.status(500).json({ error: 'Failed to retrieve Audit clients' });
  }
};

export const getMessengerClientsGstr4 = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({
      createdBy: { $in: userMatches },
      name: 'client',
      'data.gstProfile.regType': 'Composition'
    }).toArray();

    const clients = rawItems.map(item => ({
      ...item.data,
      id: item._id,
      createdAt: item.createdAt
    }));

    res.json(clients);
  } catch (err) {
    console.error('Get Messenger Clients Gstr4 Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GSTR-4 clients' });
  }
};

export const getMessengerClientsGstr9 = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    
    // Attempt to load GSTR-9 watchlist
    const watchlistDoc = await itemsColl.findOne({
      createdBy: { $in: userMatches },
      name: 'app_data_clientify_gstr9_watchlist_v2'
    });
    
    const watchlistObj = watchlistDoc ? watchlistDoc.data : {};
    const watchlistIds = [];
    if (watchlistObj) {
      Object.values(watchlistObj).forEach(arr => {
        if (Array.isArray(arr)) {
          arr.forEach(id => {
            try {
              watchlistIds.push(new ObjectId(id));
            } catch (e) {
              watchlistIds.push(id);
            }
          });
        }
      });
    }

    const query = {
      createdBy: { $in: userMatches },
      name: 'client',
      $or: [
        { _id: { $in: watchlistIds } },
        { 'data.gstProfile.gstin': { $exists: true, $ne: '' } }
      ]
    };

    const rawItems = await itemsColl.find(query).toArray();

    const clients = rawItems.map(item => ({
      ...item.data,
      id: item._id,
      createdAt: item.createdAt
    }));

    res.json(clients);
  } catch (err) {
    console.error('Get Messenger Clients Gstr9 Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GSTR-9 clients' });
  }
};

export const getRemindersLitigation = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }
    const litColl = getCollection('litigation');
    const rawLitAll = await litColl.find({
      createdBy: { $in: userMatches },
      status: { $in: ['Pending', 'Filed'] }
    }).toArray();
    const rawLit = rawLitAll.filter(
      (r) => r && (r.status === 'Pending' || (r.status === 'Filed' && Boolean(r.hearingDate)))
    );

    let records = rawLit;
    if (records.length === 0) {
      const oldLitAll = await getCollection('items').find({
        createdBy: { $in: userMatches },
        name: 'litigation',
        'data.status': { $in: ['Pending', 'Filed'] }
      }).toArray();
      records = oldLitAll
        .map(item => ({ ...item.data, id: item._id }))
        .filter((r) => r && (r.status === 'Pending' || (r.status === 'Filed' && Boolean(r.hearingDate))));
    } else {
      records = records.map(item => ({ ...item, id: item._id }));
    }

    res.json(records);
  } catch (err) {
    console.error('Get Reminders Litigation Error:', err);
    res.status(500).json({ error: 'Failed to retrieve litigation reminders' });
  }
};

export const getRemindersWork = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }
    const workColl = getCollection('misc_work');
    const rawWork = await workColl.find({
      createdBy: { $in: userMatches },
      'status': { $ne: 'Completed' }
    }).toArray();

    let records = rawWork;
    if (records.length === 0) {
      const oldWork = await getCollection('items').find({
        createdBy: { $in: userMatches },
        name: 'misc_work',
        'data.status': { $ne: 'Completed' }
      }).toArray();
      records = oldWork.map(item => ({ ...item.data, id: item._id }));
    } else {
      records = records.map(item => ({ ...item, id: item._id }));
    }

    res.json(records);
  } catch (err) {
    console.error('Get Reminders Work Error:', err);
    res.status(500).json({ error: 'Failed to retrieve misc work reminders' });
  }
};

export const getRemindersAll = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const litColl = getCollection('litigation');
    let rawLitAll = await litColl.find({
      createdBy: { $in: userMatches },
      status: { $in: ['Pending', 'Filed'] }
    }).toArray();
    let rawLit = rawLitAll.filter(
      (r) => r && (r.status === 'Pending' || (r.status === 'Filed' && Boolean(r.hearingDate)))
    );
    if (rawLit.length === 0) {
      const oldLitAll = await getCollection('items').find({
        createdBy: { $in: userMatches },
        name: 'litigation',
        'data.status': { $in: ['Pending', 'Filed'] }
      }).toArray();
      rawLit = oldLitAll
        .map(item => ({ ...item.data, id: item._id }))
        .filter((r) => r && (r.status === 'Pending' || (r.status === 'Filed' && Boolean(r.hearingDate))));
    } else {
      rawLit = rawLit.map(item => ({ ...item, id: item._id }));
    }

    const workColl = getCollection('misc_work');
    let rawWork = await workColl.find({
      createdBy: { $in: userMatches },
      'status': { $ne: 'Completed' }
    }).toArray();
    if (rawWork.length === 0) {
      const oldWork = await getCollection('items').find({
        createdBy: { $in: userMatches },
        name: 'misc_work',
        'data.status': { $ne: 'Completed' }
      }).toArray();
      rawWork = oldWork.map(item => ({ ...item.data, id: item._id }));
    } else {
      rawWork = rawWork.map(item => ({ ...item, id: item._id }));
    }

    res.json({ litigation: rawLit, work: rawWork });
  } catch (err) {
    console.error('Get Reminders All Error:', err);
    res.status(500).json({ error: 'Failed to retrieve reminders' });
  }
};

// --- Dedicated GST Notice & GST Appeal Controllers ---

const fetchSpecificLitigation = async (req, isAppeal, status) => {
  const userMatches = [req.user._id];
  if (req.user._id) {
    userMatches.push(req.user._id.toString());
    if (ObjectId.isValid(req.user._id)) {
      try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
    }
  }

  const itemsColl = getCollection('items');

  // Built highly-targeted litigation query (MongoDB equivalent of SELECT)
  const litigationQuery = {
    createdBy: { $in: userMatches },
    name: 'litigation',
    'data.category': isAppeal ? 'Appeal' : { $ne: 'Appeal' }
  };

  // Status mapping
  if (status === 'Pending') {
    litigationQuery['data.status'] = 'Pending';
  } else if (status === 'Filed') {
    litigationQuery['data.status'] = 'Filed';
  } else if (status === 'Demand') {
    if (isAppeal) {
      litigationQuery['data.status'] = { $in: ['Demand', 'Demand Sustain', 'Demand Sustained'] };
    } else {
      litigationQuery['data.status'] = 'Demand';
    }
  } else if (status === 'Drop') {
    litigationQuery['data.status'] = { $in: ['Drop', 'Dropped'] };
  }

  // Run database query selecting only necessary fields
  const rawLitigation = await itemsColl.find(
    litigationQuery,
    { projection: { _id: 1, name: 1, data: 1, createdAt: 1 } }
  ).project({ _id: 1, name: 1, data: 1, createdAt: 1 }).toArray();

  const litigation = rawLitigation.map(item => ({
    ...item.data,
    id: item._id,
    createdAt: item.createdAt
  }));

  // Fetch and project client details (SELECT id, legalName, tradeName, gstProfile, itProfile)
  const rawClients = await itemsColl.find(
    { createdBy: { $in: userMatches }, name: 'client' },
    { projection: { _id: 1, 'data.legalName': 1, 'data.tradeName': 1, 'data.gstProfile': 1, 'data.itProfile': 1 } }
  ).project({ _id: 1, 'data.legalName': 1, 'data.tradeName': 1, 'data.gstProfile': 1, 'data.itProfile': 1 }).toArray();

  const clients = rawClients.map(item => ({
    ...item.data,
    id: item._id
  }));

  return { clients, litigation };
};

export const getGstNoticePending = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, false, 'Pending');
    const io = req.app.get('io');
    if (io) io.emit('gst_notice_pending_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Notice Pending Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Notice Pending records' });
  }
};

export const getGstNoticeFiled = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, false, 'Filed');
    const io = req.app.get('io');
    if (io) io.emit('gst_notice_filed_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Notice Filed Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Notice Filed records' });
  }
};

export const getGstNoticeDemand = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, false, 'Demand');
    const io = req.app.get('io');
    if (io) io.emit('gst_notice_demand_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Notice Demand Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Notice Demand records' });
  }
};

export const getGstNoticeDrop = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, false, 'Drop');
    const io = req.app.get('io');
    if (io) io.emit('gst_notice_drop_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Notice Drop Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Notice Drop records' });
  }
};

export const getGstAppealPending = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, true, 'Pending');
    const io = req.app.get('io');
    if (io) io.emit('gst_appeal_pending_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Appeal Pending Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Appeal Pending records' });
  }
};

export const getGstAppealFiled = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, true, 'Filed');
    const io = req.app.get('io');
    if (io) io.emit('gst_appeal_filed_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Appeal Filed Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Appeal Filed records' });
  }
};

export const getGstAppealDemand = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, true, 'Demand');
    const io = req.app.get('io');
    if (io) io.emit('gst_appeal_demand_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Appeal Demand Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Appeal Demand records' });
  }
};

export const getGstAppealDrop = async (req, res) => {
  try {
    const data = await fetchSpecificLitigation(req, true, 'Drop');
    const io = req.app.get('io');
    if (io) io.emit('gst_appeal_drop_accessed', { count: data.litigation.length, timestamp: new Date() });
    res.json(data);
  } catch (err) {
    console.error('Get GST Appeal Drop Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST Appeal Drop records' });
  }
};

// --- Dedicated GST Portfolio & IT Portfolio Client Controllers ---

export const getGstClients = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({ 
      createdBy: { $in: userMatches }, 
      name: 'client'
    }).toArray();

    const gstClients = rawItems
      .map(item => ({ ...item.data, id: item._id, createdAt: item.createdAt }))
      .filter(c => c && (c.gstProfile || Boolean(c.gstProfile?.gstin) || c.tradeName || c.legalName));

    const io = req.app.get('io');
    if (io) io.emit('gst_clients_accessed', { count: gstClients.length, timestamp: new Date() });

    res.json(gstClients);
  } catch (err) {
    console.error('Get GST Clients Error:', err);
    res.status(500).json({ error: 'Failed to retrieve GST clients' });
  }
};

export const getItClients = async (req, res) => {
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const rawItems = await itemsColl.find({ 
      createdBy: { $in: userMatches }, 
      name: 'client'
    }).toArray();

    const itClients = rawItems
      .map(item => ({ ...item.data, id: item._id, createdAt: item.createdAt }))
      .filter(c => c && (c.itProfile || Boolean(c.itProfile?.pan) || c.pan));

    const io = req.app.get('io');
    if (io) io.emit('it_clients_accessed', { count: itClients.length, timestamp: new Date() });

    res.json(itClients);
  } catch (err) {
    console.error('Get IT Clients Error:', err);
    res.status(500).json({ error: 'Failed to retrieve IT clients' });
  }
};

export const deleteClientCascade = async (req, res) => {
  const { id } = req.params;
  try {
    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    const itemsColl = getCollection('items');
    const tribunalColl = getCollection('tribunal_records');
    const highcourtColl = getCollection('highcourt_records');

    const clientQuery = buildItemQuery(id, req.user._id);
    const clientDoc = await itemsColl.findOne(clientQuery);

    if (!clientDoc) {
      return res.status(404).json({ error: 'Client record not found or unauthorized' });
    }

    const legalName = (clientDoc.data?.legalName || '').trim();
    const tradeName = (clientDoc.data?.tradeName || '').trim();
    const namesToMatch = [legalName, tradeName].filter(Boolean);

    const idStrings = [id, id.toString()];
    if (ObjectId.isValid(id)) {
      try { idStrings.push(new ObjectId(id)); } catch (e) {}
    }

    const relatedFilter = {
      createdBy: { $in: userMatches },
      $or: [
        { 'data.clientId': { $in: idStrings } },
        { 'data.client_id': { $in: idStrings } }
      ]
    };

    if (namesToMatch.length > 0) {
      relatedFilter.$or.push(
        { 'data.clientName': { $in: namesToMatch } },
        { 'data.clientTradeName': { $in: namesToMatch } }
      );
    }

    await Promise.all([
      itemsColl.deleteMany(relatedFilter),
      itemsColl.deleteOne(clientQuery),
      tribunalColl && tribunalColl.deleteMany ? tribunalColl.deleteMany({ createdBy: { $in: userMatches }, $or: [{ clientId: id }, { clientName: { $in: namesToMatch } }] }).catch(() => {}) : Promise.resolve(),
      highcourtColl && highcourtColl.deleteMany ? highcourtColl.deleteMany({ createdBy: { $in: userMatches }, $or: [{ clientId: id }, { clientName: { $in: namesToMatch } }] }).catch(() => {}) : Promise.resolve()
    ]);

    const io = req.app.get('io');
    if (io) {
      const room = `user_${req.user._id.toString()}`;
      io.to(room).emit('db_item_change', { type: 'delete', id, category: 'client', timestamp: new Date() });
    }

    res.json({ success: true, message: 'Client and all associated records permanently removed.' });
  } catch (err) {
    console.error('Delete Client Cascade Error:', err);
    res.status(500).json({ error: 'Failed to delete client records.' });
  }
};

export const bulkCreateClients = async (req, res) => {
  const { clients } = req.body;
  if (!Array.isArray(clients) || clients.length === 0) {
    return res.status(400).json({ error: 'Array of clients is required for bulk creation.' });
  }

  try {
    const items = getCollection('items');
    const now = new Date();

    const userMatches = [req.user._id];
    if (req.user._id) {
      userMatches.push(req.user._id.toString());
      if (ObjectId.isValid(req.user._id)) {
        try { userMatches.push(new ObjectId(req.user._id)); } catch (e) {}
      }
    }

    // Fetch existing clients to prevent duplicate GSTIN/PAN additions
    let existingClients = [];
    if (items.find) {
      existingClients = await items.find({
        name: 'client',
        createdBy: { $in: userMatches }
      }).toArray();
    }

    const gstinMap = new Map();
    const panMap = new Map();

    existingClients.forEach(item => {
      const gstin = item.data?.gstProfile?.gstin ? item.data.gstProfile.gstin.trim().toUpperCase() : null;
      const pan = (item.data?.pan || item.data?.itProfile?.pan || (gstin && gstin.length >= 12 ? gstin.substring(2, 12) : null))?.trim().toUpperCase();

      if (gstin && !gstinMap.has(gstin)) gstinMap.set(gstin, item);
      if (pan && !panMap.has(pan)) panMap.set(pan, item);
    });

    let insertedCount = 0;
    let updatedCount = 0;
    const batchGstinsSeen = new Set();
    const batchPansSeen = new Set();

    for (const clientData of clients) {
      if (!clientData) continue;

      const rawGstin = clientData.gstProfile?.gstin ? clientData.gstProfile.gstin.trim().toUpperCase() : null;
      const rawPan = (clientData.pan || clientData.itProfile?.pan || (rawGstin && rawGstin.length >= 12 ? rawGstin.substring(2, 12) : null))?.trim().toUpperCase();

      // Deduplicate rows within the same imported batch
      if (rawGstin && batchGstinsSeen.has(rawGstin)) {
        continue;
      }
      if (rawGstin) batchGstinsSeen.add(rawGstin);
      if (rawPan) batchPansSeen.add(rawPan);

      // Check if client already exists in the database by GSTIN or PAN
      const existingItem = (rawGstin ? gstinMap.get(rawGstin) : null) || (rawPan ? panMap.get(rawPan) : null);

      if (existingItem) {
        // Update & merge existing client instead of creating duplicate
        const mergedData = {
          ...existingItem.data,
          ...clientData,
          tradeName: clientData.tradeName && clientData.tradeName !== 'Unknown Client' ? clientData.tradeName : (existingItem.data.tradeName || clientData.tradeName),
          legalName: clientData.legalName && clientData.legalName !== 'Unknown Entity' ? clientData.legalName : (existingItem.data.legalName || clientData.legalName),
          mobile: clientData.mobile || existingItem.data.mobile || '',
          email: clientData.email || existingItem.data.email || '',
          status: clientData.status || existingItem.data.status || 'Active',
          gstProfile: clientData.gstProfile ? {
            ...(existingItem.data.gstProfile || {}),
            ...clientData.gstProfile,
            gstin: rawGstin || existingItem.data.gstProfile?.gstin,
            pan: rawPan || existingItem.data.gstProfile?.pan || (rawGstin ? rawGstin.substring(2, 12) : ''),
            username: clientData.gstProfile.username || existingItem.data.gstProfile?.username || rawGstin || '',
            password: clientData.gstProfile.password || existingItem.data.gstProfile?.password || '',
            stakeholders: (existingItem.data.gstProfile?.stakeholders && existingItem.data.gstProfile.stakeholders.length > 0)
              ? existingItem.data.gstProfile.stakeholders
              : (clientData.gstProfile.stakeholders || [])
          } : existingItem.data.gstProfile,
          itProfile: clientData.itProfile ? {
            ...(existingItem.data.itProfile || {}),
            ...clientData.itProfile,
            pan: rawPan || existingItem.data.itProfile?.pan || (rawGstin ? rawGstin.substring(2, 12) : ''),
            username: clientData.itProfile.username || existingItem.data.itProfile?.username || rawPan || '',
            password: clientData.itProfile.password || existingItem.data.itProfile?.password || ''
          } : existingItem.data.itProfile
        };

        if (items.updateOne) {
          await items.updateOne({ _id: existingItem._id }, { $set: { data: mergedData, updatedAt: now } });
        }
        existingItem.data = mergedData;
        updatedCount++;
      } else {
        // Fresh new client insertion
        const newItem = {
          name: 'client',
          data: {
            ...clientData,
            gstProfile: clientData.gstProfile ? {
              ...clientData.gstProfile,
              gstin: rawGstin || clientData.gstProfile.gstin,
              pan: rawPan || clientData.gstProfile.pan || (rawGstin ? rawGstin.substring(2, 12) : '')
            } : undefined,
            itProfile: clientData.itProfile ? {
              ...clientData.itProfile,
              pan: rawPan || clientData.itProfile.pan || (rawGstin ? rawGstin.substring(2, 12) : '')
            } : undefined
          },
          createdBy: req.user._id,
          creatorName: req.user.username,
          createdAt: now,
          updatedAt: now
        };

        if (items.insertOne) {
          const insertResult = await items.insertOne(newItem);
          const insertedId = insertResult.insertedId || newItem._id;
          newItem._id = insertedId;
          newItem.data.id = insertedId.toString();
        }

        if (rawGstin) gstinMap.set(rawGstin, newItem);
        if (rawPan) panMap.set(rawPan, newItem);
        insertedCount++;
      }
    }

    const io = req.app.get('io');
    if (io) {
      const room = `user_${req.user._id.toString()}`;
      io.to(room).emit('db_item_change', {
        type: 'bulk_insert',
        category: 'client',
        count: insertedCount,
        updatedCount,
        timestamp: now
      });
    }

    res.status(200).json({ success: true, insertedCount, updatedCount });
  } catch (err) {
    console.error('Bulk Create Clients Error:', err);
    res.status(500).json({ error: 'Failed to bulk import clients.' });
  }
};



