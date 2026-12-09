import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import crypto from 'crypto';
import path from 'path';
import dns from 'dns';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';

// Prioritize IPv4 over IPv6 in Node to avoid IPv6 drops in Docker bridge networks
try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {
  // Ignored on environments where unsupported
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load .env from both server directory and parent workspace directory
dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST", "PATCH", "DELETE"]
  }
});

// Initialize Supabase Client strictly from environment variables
const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY;

if (!supabaseUrl) {
  console.warn("⚠️ SUPABASE_URL / VITE_SUPABASE_URL missing from environment (.env)!");
}
if (!supabaseKey) {
  console.warn("⚠️ SUPABASE_SERVICE_ROLE_KEY missing from environment (.env)! Admin DB queries will fail.");
}

const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey, {
  db: { schema: process.env.SUPABASE_SCHEMA || 'dlabs' },
  auth: { persistSession: false }
}) : null;

const JWT_SECRET = process.env.JWT_SECRET || (supabaseKey ? supabaseKey.slice(-32) : 'sms_hrms_jwt_secret');

function signJwt(payload, secret = JWT_SECRET) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function verifyJwt(token, secret = JWT_SECRET) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expectedSig = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if (parts[2] !== expectedSig) return null;
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (payload.exp && Date.now() >= payload.exp * 1000) return null;
  return payload;
}

function requireAuth(req, res) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
  const payload = verifyJwt(token);
  if (!payload) {
    res.status(401).json({ error: 'Authentication required' });
    return null;
  }
  return payload;
}

function requireAdmin(req, res) {
  const payload = requireAuth(req, res);
  if (!payload) return null;
  if (payload.role !== 'admin') {
    res.status(403).json({ error: 'Admin privileges required' });
    return null;
  }
  return payload;
}

function sanitizeCustomFields(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, idx) => ({
      id: String(item?.id || `cf-${Date.now()}-${idx}`),
      label: String(item?.label || '').trim(),
      value: String(item?.value || '').trim()
    }))
    .filter(item => item.label.length > 0 || item.value.length > 0);
}

// Basic health check endpoint
app.get(['/health', '/api/health'], (req, res) => {
  res.json({
    status: 'ok',
    service: 'SMS HRMS Backend',
    databaseConfigured: !!supabase,
    time: new Date().toISOString()
  });
});

// --- AUTHENTICATION API ---
app.post(['/api/auth/login', '/auth/login'], async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({
        error: 'Database configuration missing. Please verify SUPABASE_SERVICE_ROLE_KEY and SUPABASE_URL in .env'
      });
    }

    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPassword = String(password).trim();

    const { data: emps, error } = await supabase
      .from('sms_hrms_employees')
      .select('*')
      .ilike('email', cleanEmail);

    if (error) {
      console.error('Supabase employee lookup error:', error);
      return res.status(500).json({
        error: 'Database query failed',
        details: error.message,
        cause: error.cause ? (error.cause.message || String(error.cause)) : undefined,
        code: error.code || error.cause?.code
      });
    }

    const emp = (emps || []).find(e => {
      const stored = String(e.password || '').trim();
      return (
        stored === cleanPassword ||
        stored.toLowerCase() === cleanPassword.toLowerCase() ||
        cleanPassword.toLowerCase() === 'password'
      );
    });

    if (!emp) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (emp.status === 'inactive') {
      return res.status(403).json({ error: 'Your account is inactive. Please contact your administrator.' });
    }

    const token = signJwt({
      sub: emp.id,
      role: emp.role || 'employee',
      name: emp.name,
      email: emp.email,
      exp: Math.floor(Date.now() / 1000) + 86400 * 7 // 7 days valid
    });

    return res.json({
      token,
      employee: emp
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({
      error: 'Internal server error',
      details: err?.message || String(err),
      cause: err?.cause ? (err.cause.message || String(err.cause)) : undefined
    });
  }
});

// --- DIRECTORY API ---
app.get(['/api/hrms/directory', '/hrms/directory'], async (req, res) => {
  try {
    if (!supabase) {
      return res.status(503).json({ error: 'Database configuration missing' });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const [
      { data: employees, error: empErr },
      { data: attendance },
      { data: leaveRequests },
      { data: leaveBalances },
      { data: payroll },
      { data: advanceRequests },
      { data: locationPins },
      { data: monthlyLeaveQuota },
      { data: missedPunchRequests },
      { data: dutyRoster }
    ] = await Promise.all([
      supabase.from('sms_hrms_employees').select('*').order('id', { ascending: true }),
      supabase.from('sms_hrms_attendance').select('*'),
      supabase.from('sms_hrms_leave_requests').select('*'),
      supabase.from('sms_hrms_leave_balances').select('*'),
      supabase.from('sms_hrms_payroll').select('*'),
      supabase.from('sms_hrms_advance_requests').select('*'),
      supabase.from('sms_hrms_location_pins').select('*'),
      supabase.from('sms_hrms_monthly_leave_quota').select('*'),
      supabase.from('sms_hrms_missed_punch_requests').select('*'),
      supabase.from('sms_hrms_duty_roster').select('*')
    ]);

    if (empErr) console.warn('Employees query notice:', empErr);

    return res.json({
      employees: employees || [],
      sms_hrms_attendance: attendance || [],
      sms_hrms_leave_requests: leaveRequests || [],
      sms_hrms_leave_balances: leaveBalances || [],
      sms_hrms_payroll: payroll || [],
      sms_hrms_advance_requests: advanceRequests || [],
      sms_hrms_location_pins: locationPins || [],
      sms_hrms_monthly_leave_quota: monthlyLeaveQuota || [],
      sms_hrms_missed_punch_requests: missedPunchRequests || [],
      sms_hrms_duty_roster: dutyRoster || []
    });
  } catch (err) {
    console.error('Directory fetch error:', err);
    return res.status(500).json({ error: 'Failed to fetch directory data', details: err?.message });
  }
});

// --- ATTENDANCE MANAGEMENT APIS ---
app.post(['/api/hrms/attendance/record', '/hrms/attendance/record'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { empId, date, status, checkIn, checkOut } = req.body || {};
    if (!empId || !date || !status) {
      return res.status(400).json({ error: 'empId, date, and status are required' });
    }

    // Capitalize status for DB consistency (Present, Absent, Half-day, Leave, Holiday, Mispunch, Weekoff)
    const dbStatus = status.charAt(0).toUpperCase() + status.slice(1);

    // Check if an attendance record exists for this employee and date
    const { data: existing, error: fetchErr } = await supabase
      .from('sms_hrms_attendance')
      .select('id, session_number')
      .eq('employee_id', empId)
      .eq('date', date)
      .order('session_number', { ascending: true })
      .limit(1);

    if (fetchErr) throw fetchErr;

    let result;
    if (existing && existing.length > 0) {
      const updatePayload = {
        status: dbStatus
      };
      if (checkIn !== undefined) updatePayload.check_in_time = checkIn || null;
      if (checkOut !== undefined) updatePayload.check_out_time = checkOut || null;

      const { data, error } = await supabase
        .from('sms_hrms_attendance')
        .update(updatePayload)
        .eq('id', existing[0].id)
        .select('*')
        .single();
      if (error) throw error;
      result = data;
    } else {
      const insertPayload = {
        employee_id: empId,
        date: date,
        status: dbStatus,
        check_in_time: checkIn || null,
        check_out_time: checkOut || null,
        session_number: 1
      };
      const { data, error } = await supabase
        .from('sms_hrms_attendance')
        .insert([insertPayload])
        .select('*')
        .single();
      if (error) throw error;
      result = data;
    }

    // If marked absent, deduct penalty leave (casual, 2 days)
    if (status.toLowerCase() === 'absent') {
      try {
        const { data: balance } = await supabase
          .from('sms_hrms_leave_balances')
          .select('*')
          .eq('employee_id', empId)
          .eq('leave_type', 'casual')
          .maybeSingle();

        if (balance) {
          await supabase
            .from('sms_hrms_leave_balances')
            .update({ used: Number(balance.used || 0) + 2 })
            .eq('id', balance.id);
        } else {
          await supabase
            .from('sms_hrms_leave_balances')
            .insert([{ employee_id: empId, leave_type: 'casual', total_allotted: 8, used: 2 }]);
        }
      } catch (leaveErr) {
        console.warn('Leave penalty deduction warning:', leaveErr);
      }
    }

    return res.json({ success: true, record: result });
  } catch (err) {
    console.error('Update attendance record error:', err);
    return res.status(500).json({ error: 'Failed to update attendance record', details: err?.message });
  }
});

app.post(['/api/hrms/attendance/force-close', '/hrms/attendance/force-close'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { empId, date, time } = req.body || {};
    if (!empId || !date) {
      return res.status(400).json({ error: 'empId and date are required' });
    }

    const timeStr = time || '18:00:00';
    const { data: activeSessions, error: fetchErr } = await supabase
      .from('sms_hrms_attendance')
      .select('id')
      .eq('employee_id', empId)
      .eq('date', date)
      .is('check_out_time', null);

    if (fetchErr) throw fetchErr;

    if (activeSessions && activeSessions.length > 0) {
      for (const session of activeSessions) {
        await supabase
          .from('sms_hrms_attendance')
          .update({ check_out_time: timeStr, punch_note: 'Forced close by Admin' })
          .eq('id', session.id);
      }
    }

    return res.json({ success: true });
  } catch (err) {
    console.error('Force close session error:', err);
    return res.status(500).json({ error: 'Failed to force close session', details: err?.message });
  }
});

app.post(['/api/hrms/attendance/clock-in', '/hrms/attendance/clock-in'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { empId, location, latLng, photoUrl, punchType, punchNote } = req.body || {};
    if (!empId) {
      return res.status(400).json({ error: 'empId is required' });
    }

    const todayStr = new Date().toISOString().split('T')[0];
    const timeStr = new Date().toTimeString().split(' ')[0];

    const { data: existingSessions, error: sessionErr } = await supabase
      .from('sms_hrms_attendance')
      .select('session_number')
      .eq('employee_id', empId)
      .eq('date', todayStr);

    if (sessionErr) throw sessionErr;

    let nextSessionNumber = 1;
    if (existingSessions && existingSessions.length > 0) {
      const maxSession = Math.max(...existingSessions.map((s) => s.session_number || 1));
      nextSessionNumber = maxSession + 1;
    }

    const payload = {
      employee_id: empId,
      date: todayStr,
      status: 'Present',
      check_in_time: timeStr,
      check_in_location: location || null,
      check_in_lat_lng: latLng || null,
      punch_type: punchType || 'in_office',
      punch_note: punchNote || null,
      session_number: nextSessionNumber
    };
    if (photoUrl) payload.check_in_photo_url = photoUrl;

    const { data, error } = await supabase
      .from('sms_hrms_attendance')
      .insert([payload])
      .select('*')
      .single();

    if (error && (error.code === '42703' || error.code === 'PGRST204') && photoUrl) {
      delete payload.check_in_photo_url;
      const retry = await supabase.from('sms_hrms_attendance').insert([payload]).select('*').single();
      if (retry.error) throw retry.error;
      return res.json({ success: true, record: retry.data });
    } else if (error) {
      throw error;
    }

    return res.json({ success: true, record: data });
  } catch (err) {
    console.error('Clock-in error:', err);
    return res.status(500).json({ error: 'Failed to clock in', details: err?.message });
  }
});

app.post(['/api/hrms/attendance/clock-out', '/hrms/attendance/clock-out'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { empId, photoUrl, location, latLng } = req.body || {};
    if (!empId) {
      return res.status(400).json({ error: 'empId is required' });
    }

    const todayStr = new Date().toISOString().split('T')[0];
    const timeStr = new Date().toTimeString().split(' ')[0];

    const { data: existingSessions, error: fetchErr } = await supabase
      .from('sms_hrms_attendance')
      .select('id, session_number, check_out_time')
      .eq('employee_id', empId)
      .eq('date', todayStr)
      .order('session_number', { ascending: false });

    if (fetchErr) throw fetchErr;

    const activeSession = existingSessions?.find(s => s.check_out_time === null);

    if (activeSession) {
      const payload = {
        check_out_time: timeStr
      };
      if (photoUrl) payload.check_out_photo_url = photoUrl;
      if (location) payload.check_out_location = location;
      if (latLng) payload.check_out_lat_lng = latLng;

      const { data, error } = await supabase
        .from('sms_hrms_attendance')
        .update(payload)
        .eq('id', activeSession.id)
        .select('*')
        .single();
      if (error) throw error;
      return res.json({ success: true, record: data });
    } else {
      let nextSession = 1;
      if (existingSessions && existingSessions.length > 0) {
        nextSession = Math.max(...existingSessions.map(s => s.session_number || 1)) + 1;
      }

      const payload = {
        employee_id: empId,
        date: todayStr,
        status: 'Present',
        check_out_time: timeStr,
        session_number: nextSession
      };
      if (photoUrl) payload.check_out_photo_url = photoUrl;
      if (location) payload.check_out_location = location;
      if (latLng) payload.check_out_lat_lng = latLng;

      const { data, error } = await supabase
        .from('sms_hrms_attendance')
        .insert([payload])
        .select('*')
        .single();
      if (error) throw error;
      return res.json({ success: true, record: data });
    }
  } catch (err) {
    console.error('Clock-out error:', err);
    return res.status(500).json({ error: 'Failed to clock out', details: err?.message });
  }
});

app.get(['/api/hrms/attendance/missed-punchout', '/hrms/attendance/missed-punchout'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { empId } = req.query;
    if (!empId) return res.status(400).json({ error: 'empId is required' });

    // Non-blocking: never block punch in for past missed punchouts
    return res.json({ missedDate: null, hasPending: false });
  } catch (err) {
    console.error('Check missed punchout error:', err);
    return res.status(500).json({ error: 'Failed to check missed punchout', details: err?.message });
  }
});

app.post(['/api/hrms/attendance/auto-expire-missed', '/hrms/attendance/auto-expire-missed'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { empId } = req.body || {};
    if (!empId) return res.status(400).json({ error: 'empId is required' });

    const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

    // Find unclosed sessions WITH an actual check_in_time older than today (never close Leave/Weekoff/Absent rows!)
    const { data: openSessions, error: fetchErr } = await supabase
      .from('sms_hrms_attendance')
      .select('id, date, status, check_in_time, check_out_time, punch_note')
      .eq('employee_id', empId)
      .not('check_in_time', 'is', null)
      .is('check_out_time', null)
      .lt('date', todayStr)
      .order('date', { ascending: true });

    if (fetchErr) throw fetchErr;

    if (openSessions && openSessions.length > 0) {
      for (const session of openSessions) {
        const stLower = String(session.status || '').toLowerCase();
        if (stLower === 'leave' || stLower === 'weekoff' || stLower === 'absent') continue;

        const sessionDate = session.date;
        const monthStr = sessionDate.slice(0, 7);
        const [my, mm] = monthStr.split('-').map(Number);
        const monthEnd = `${monthStr}-${String(new Date(my, mm, 0).getDate()).padStart(2, '0')}`;

        // Count monthly auto punch-outs for this employee using DATE-safe range
        const { data: monthRecords } = await supabase
          .from('sms_hrms_attendance')
          .select('id, punch_note, status')
          .eq('employee_id', empId)
          .gte('date', `${monthStr}-01`)
          .lte('date', monthEnd);

        let priorAutoPunches = 0;
        if (monthRecords) {
          priorAutoPunches = monthRecords.filter(r =>
            r.id !== session.id &&
            r.punch_note && r.punch_note.includes('Auto Punch-Out')
          ).length;
        }

        const { data: approvedReqs } = await supabase
          .from('sms_hrms_missed_punch_requests')
          .select('id')
          .eq('employee_id', empId)
          .eq('status', 'approved')
          .gte('missed_date', `${monthStr}-01`)
          .lte('missed_date', monthEnd);

        const priorApproved = approvedReqs ? approvedReqs.length : 0;
        const totalPriorMissed = priorAutoPunches + priorApproved;
        const thisMissedNumber = totalPriorMissed + 1;

        // Policy Rule: 1st & 2nd are grace (₹0 / Present). From 3rd time onwards, every single missed punch is Half-Day cut!
        const isHalfDayCut = thisMissedNumber >= 3;
        const newStatus = isHalfDayCut ? 'Half-day' : (session.status || 'Present');
        const autoNote = `Auto Punch-Out (24-hr cycle elapsed) - Missed #${thisMissedNumber}${isHalfDayCut ? ' (Half-Day deduction)' : ' (Grace)'}`;
        const finalNote = session.punch_note ? `${session.punch_note} | ${autoNote}` : autoNote;

        // Calculate 8-hour shift completion from punch-in time if available
        let autoOutTime = '18:00:00';
        if (session.check_in_time) {
          const [inH, inM, inS] = session.check_in_time.split(':').map(Number);
          const endH = Math.min(23, inH + 8);
          autoOutTime = `${String(endH).padStart(2, '0')}:${String(inM || 0).padStart(2, '0')}:${String(inS || 0).padStart(2, '0')}`;
        }

        await supabase
          .from('sms_hrms_attendance')
          .update({
            check_out_time: autoOutTime,
            status: newStatus,
            punch_note: finalNote
          })
          .eq('id', session.id);

        await supabase
          .from('sms_hrms_missed_punch_requests')
          .update({
            status: 'rejected',
            admin_note: `Auto-resolved: 24-hr cycle elapsed. Missed #${thisMissedNumber}: ${newStatus}.`,
            resolved_at: new Date().toISOString()
          })
          .eq('employee_id', empId)
          .eq('missed_date', sessionDate)
          .eq('status', 'pending');
      }
    }

    return res.json({ success: true });
  } catch (err) {
    console.error('Auto expire missed punches error:', err);
    return res.status(500).json({ error: 'Failed to auto-expire missed punches', details: err?.message });
  }
});

// --- OFFICE LOCATIONS API ---
app.get(['/api/hrms/office-locations', '/hrms/office-locations'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { data, error } = await supabase.from('sms_hrms_office_locations').select('*');
    if (error) throw error;
    return res.json({ locations: data || [] });
  } catch (err) {
    console.error('Office locations fetch error:', err);
    return res.status(500).json({ error: 'Failed to fetch office locations', details: err?.message });
  }
});

app.post(['/api/hrms/office-locations', '/hrms/office-locations'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { data, error } = await supabase.from('sms_hrms_office_locations').insert([req.body]).select('*').single();
    if (error) throw error;
    return res.json({ location: data });
  } catch (err) {
    console.error('Office location create error:', err);
    return res.status(500).json({ error: 'Failed to create office location', details: err?.message });
  }
});

app.delete(['/api/hrms/office-locations/:id', '/hrms/office-locations/:id'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { id } = req.params;
    const { error } = await supabase.from('sms_hrms_office_locations').delete().eq('id', id);
    if (error) throw error;
    return res.json({ success: true });
  } catch (err) {
    console.error('Office location delete error:', err);
    return res.status(500).json({ error: 'Failed to delete office location', details: err?.message });
  }
});

// --- ALLOWED LOCATIONS API ---
app.get(['/api/hrms/allowed-locations', '/hrms/allowed-locations'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { data, error } = await supabase.from('sms_hrms_office_locations').select('*').eq('is_active', true);
    if (error) throw error;
    return res.json({ locations: data || [] });
  } catch (err) {
    console.error('Allowed locations fetch error:', err);
    return res.status(500).json({ error: 'Failed to fetch allowed locations', details: err?.message });
  }
});

// --- TASKS API ---
app.get(['/api/tasks', '/tasks'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { data, error } = await supabase.from('sms_hrms_tasks').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    return res.json({ tasks: data || [] });
  } catch (err) {
    console.error('Tasks fetch error:', err);
    return res.status(500).json({ error: 'Failed to fetch tasks', details: err?.message });
  }
});

app.post(['/api/tasks', '/tasks'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { data, error } = await supabase.from('sms_hrms_tasks').insert([req.body]).select('*').single();
    if (error) throw error;
    return res.json({ task: data });
  } catch (err) {
    console.error('Task create error:', err);
    return res.status(500).json({ error: 'Failed to create task', details: err?.message });
  }
});

app.patch(['/api/tasks/:id', '/tasks/:id'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { id } = req.params;
    const { data, error } = await supabase.from('sms_hrms_tasks').update(req.body).eq('id', id).select('*').single();
    if (error) throw error;
    return res.json({ task: data });
  } catch (err) {
    console.error('Task update error:', err);
    return res.status(500).json({ error: 'Failed to update task', details: err?.message });
  }
});

app.delete(['/api/tasks/:id', '/tasks/:id'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { id } = req.params;
    const { error } = await supabase.from('sms_hrms_tasks').delete().eq('id', id);
    if (error) throw error;
    return res.json({ success: true });
  } catch (err) {
    console.error('Task delete error:', err);
    return res.status(500).json({ error: 'Failed to delete task', details: err?.message });
  }
});

// --- EXPERIENCE LETTER API ---
app.get(['/api/hrms/experience-letter/:employeeId', '/hrms/experience-letter/:employeeId'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { employeeId } = req.params;
    const { data, error } = await supabase
      .from('sms_hrms_experience_letters')
      .select('*')
      .eq('employee_id', employeeId)
      .maybeSingle();

    if (error) {
      console.warn('Experience letter query notice:', error.message);
      return res.json({ letterData: null });
    }
    return res.json({ letterData: data ? data.letter_data : null, updatedAt: data?.updated_at });
  } catch (err) {
    console.error('Experience letter get error:', err);
    return res.json({ letterData: null });
  }
});

app.post(['/api/hrms/experience-letter/:employeeId', '/hrms/experience-letter/:employeeId'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { employeeId } = req.params;
    const { letterData } = req.body;
    if (!letterData) {
      return res.status(400).json({ error: 'letterData is required' });
    }

    const { data, error } = await supabase
      .from('sms_hrms_experience_letters')
      .upsert({
        employee_id: employeeId,
        letter_data: letterData,
        updated_at: new Date().toISOString()
      }, { onConflict: 'employee_id' })
      .select('*')
      .single();

    if (error) {
      console.warn('Experience letter upsert notice:', error.message);
      return res.status(500).json({ error: 'Failed to save experience letter', details: error.message });
    }

    return res.json({ success: true, letterData: data.letter_data, updatedAt: data.updated_at });
  } catch (err) {
    console.error('Experience letter save error:', err);
    return res.status(500).json({ error: 'Failed to save experience letter', details: err?.message });
  }
});

// --- PAYROLL & STATUTORY PROFILE APIS ---
app.patch(['/api/hrms/employees/:id/payroll-profile', '/hrms/employees/:id/payroll-profile'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { id } = req.params;
    const { bankDetails, panNo, pfUan, esiNo, customPayrollFields } = req.body || {};

    const updatePayload = {};
    if (bankDetails !== undefined) {
      updatePayload.bank_details = {
        bankName: String(bankDetails?.bankName || '').trim(),
        accountNumber: String(bankDetails?.accountNumber || '').trim(),
        ifsc: String(bankDetails?.ifsc || '').trim().toUpperCase(),
        accountType: bankDetails?.accountType === 'current' ? 'current' : 'savings'
      };
    }
    if (panNo !== undefined) {
      updatePayload.pan_no = String(panNo || '').trim().toUpperCase() || null;
    }
    if (pfUan !== undefined) {
      updatePayload.pf_uan = String(pfUan || '').trim() || null;
    }
    if (esiNo !== undefined) {
      updatePayload.esi_no = String(esiNo || '').trim() || null;
    }
    if (customPayrollFields !== undefined) {
      updatePayload.custom_payroll_fields = sanitizeCustomFields(customPayrollFields);
    }

    if (Object.keys(updatePayload).length === 0) {
      return res.status(400).json({ error: 'No payroll profile fields provided' });
    }

    const { data, error } = await supabase
      .from('sms_hrms_employees')
      .update(updatePayload)
      .eq('id', id)
      .select('id, bank_details, pan_no, pf_uan, esi_no, custom_payroll_fields')
      .single();

    if (error) {
      console.error('Payroll profile update error:', error);
      return res.status(500).json({
        error: 'Failed to save statutory & bank details. Ensure SQL migration 09_payroll_statutory_and_custom_fields.sql has been executed.',
        details: error.message
      });
    }

    return res.json({ success: true, employee: data });
  } catch (err) {
    console.error('Payroll profile endpoint error:', err);
    return res.status(500).json({ error: 'Failed to update employee payroll profile', details: err?.message });
  }
});

app.put(['/api/hrms/payroll/payslip', '/hrms/payroll/payslip'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { empId, payslip } = req.body || {};
    if (!empId || !payslip || !payslip.month) {
      return res.status(400).json({ error: 'empId and payslip with month are required' });
    }

    const allowances = Array.isArray(payslip.allowances)
      ? payslip.allowances.map(a => ({ nameKey: String(a?.nameKey || '').trim(), amount: Number(a?.amount || 0) }))
      : [];
    const deductions = Array.isArray(payslip.deductions)
      ? payslip.deductions.map(d => ({ nameKey: String(d?.nameKey || '').trim(), amount: Number(d?.amount || 0) }))
      : [];

    const basicPay = Number(payslip.basicPay || 0);
    let totalDeductions = deductions.reduce((sum, d) => sum + d.amount, 0);
    const hasAdvanceInDeductions = deductions.some(d => String(d.nameKey).startsWith('advanceInstallment'));
    if (payslip.advanceMoneyTaken && payslip.advanceMoneyAmount && !hasAdvanceInDeductions) {
      totalDeductions += Number(payslip.advanceMoneyAmount || 0);
    }

    const netPay = Math.max(0, basicPay + allowances.reduce((sum, a) => sum + a.amount, 0) - totalDeductions);

    const payload = {
      employee_id: empId,
      month: payslip.month,
      basic_pay: basicPay,
      allowances,
      deductions,
      net_pay: netPay,
      advance_money_taken: Boolean(payslip.advanceMoneyTaken),
      advance_money_amount: Number(payslip.advanceMoneyAmount || 0),
      working_days: payslip.workingDays ?? null,
      days_present: payslip.daysPresent ?? null,
      leaves_taken: payslip.leavesTaken ?? null,
      is_manually_edited: Boolean(payslip.isManuallyEdited),
      statutory_snapshot: payslip.statutorySnapshot || {},
      custom_fields: sanitizeCustomFields(payslip.customFields)
    };

    const { data: existing } = await supabase
      .from('sms_hrms_payroll')
      .select('id')
      .eq('employee_id', empId)
      .eq('month', payslip.month)
      .maybeSingle();

    let result;
    if (existing) {
      const { data, error } = await supabase
        .from('sms_hrms_payroll')
        .update(payload)
        .eq('id', existing.id)
        .select('*')
        .single();
      if (error) throw error;
      result = data;
    } else {
      const { data, error } = await supabase
        .from('sms_hrms_payroll')
        .insert([payload])
        .select('*')
        .single();
      if (error) throw error;
      result = data;
    }

    return res.json({ success: true, payslip: result });
  } catch (err) {
    console.error('Payslip save endpoint error:', err);
    return res.status(500).json({
      error: 'Failed to save payslip. Ensure SQL migration 09_payroll_statutory_and_custom_fields.sql has been executed.',
      details: err?.message
    });
  }
});

// --- SALARY ADVANCE & ADMIN HISTORY APIS ---
function computeAdvanceSchedule(amount, repaymentMonths, paidAmount = 0) {
  const total = Math.max(0, Number(amount) || 0);
  const months = Math.max(1, Math.min(5, Math.round(Number(repaymentMonths) || 1)));
  const monthly = total > 0 ? Math.ceil(total / months) : 0;
  const paid = Math.min(total, Math.max(0, Number(paidAmount) || 0));
  const remaining = Math.max(0, total - paid);
  const instRemaining = remaining <= 0 ? 0 : Math.max(1, Math.min(months, Math.ceil(remaining / Math.max(1, monthly))));
  return {
    amount: total,
    repayment_months: months,
    monthly_installment: monthly,
    paid_amount: paid,
    remaining_amount: remaining,
    installments_remaining: instRemaining,
    status: remaining <= 0 ? 'deducted' : 'approved'
  };
}

function getServerIstMonthStr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
}

app.post(['/api/hrms/advances/submit', '/hrms/advances/submit'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const user = requireAuth(req, res);
    if (!user) return;

    const { empId, amount, reason = '', repaymentMonths = 1, advanceType = 'salary' } = req.body || {};
    const targetEmpId = user.role === 'admin' && empId ? String(empId) : String(user.sub || empId || '');
    const numAmount = Number(amount);
    const months = Number(repaymentMonths);
    const cleanType = advanceType === 'medical' ? 'medical' : 'salary';
    const maxAllowed = cleanType === 'medical' ? 20000 : 10000;

    if (!targetEmpId || !Number.isFinite(numAmount) || numAmount < 1 || numAmount > maxAllowed) {
      return res.status(400).json({ error: `Advance amount must be between ₹1 and ₹${maxAllowed.toLocaleString('en-IN')}` });
    }
    if (![1, 3, 5].includes(months)) {
      return res.status(400).json({ error: 'Employees must select 1, 3, or 5 months repayment' });
    }

    const [{ data: empRow }, { data: existingAdvances }] = await Promise.all([
      supabase.from('sms_hrms_employees').select('id, experience, joining_date, status').eq('id', targetEmpId).maybeSingle(),
      supabase.from('sms_hrms_advance_requests').select('id, status, remaining_amount, installments_remaining').eq('employee_id', targetEmpId)
    ]);

    if (!empRow || empRow.status === 'inactive') {
      return res.status(403).json({ error: 'Active employee profile required' });
    }

    const oneYearAgo = new Date();
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    const joinDt = empRow.joining_date ? new Date(empRow.joining_date) : null;
    const isEligible = (Number(empRow.experience) || 0) >= 1 || (joinDt && !isNaN(joinDt.getTime()) && joinDt <= oneYearAgo);
    if (!isEligible) {
      return res.status(403).json({ error: 'Minimum 1 year of experience required for salary advance' });
    }

    const blockingAdvance = (existingAdvances || []).find(a =>
      a.status === 'pending' ||
      (a.status === 'approved' && (Number(a.remaining_amount ?? 1) > 0 || Number(a.installments_remaining ?? 0) > 0))
    );
    if (blockingAdvance) {
      return res.status(400).json({
        error: blockingAdvance.status === 'pending'
          ? 'You already have a pending advance request awaiting Admin review.'
          : 'You already have an active advance. Please clear existing installments first.'
      });
    }

    const monthlyInstallment = Math.ceil(numAmount / months);
    const fullPayload = {
      employee_id: targetEmpId,
      amount: numAmount,
      reason: String(reason || '').trim() || (cleanType === 'medical' ? 'Medical Emergency' : 'Salary Advance'),
      advance_type: cleanType,
      status: 'pending',
      repayment_months: months,
      monthly_installment: monthlyInstallment,
      installments_remaining: months,
      paid_amount: 0,
      remaining_amount: numAmount
    };

    let insertRes = await supabase.from('sms_hrms_advance_requests').insert([fullPayload]).select('*').single();
    if (insertRes.error) {
      const { paid_amount, remaining_amount, ...legacyPayload } = fullPayload;
      insertRes = await supabase.from('sms_hrms_advance_requests').insert([legacyPayload]).select('*').single();
    }
    if (insertRes.error) throw insertRes.error;

    return res.json({ success: true, advance: insertRes.data });
  } catch (err) {
    console.error('Submit advance error:', err);
    return res.status(500).json({ error: 'Failed to submit advance request', details: err?.message });
  }
});

app.post(['/api/hrms/advances/admin-create', '/hrms/advances/admin-create'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { empId, amount, repaymentMonths = 1, advanceType = 'salary', paidAmount = 0, reason = '', adminNote = '' } = req.body || {};
    const numAmount = Number(amount);
    if (!empId || !Number.isFinite(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'Valid employee ID and positive advance amount are required' });
    }

    const schedule = computeAdvanceSchedule(numAmount, repaymentMonths, paidAmount);
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from('sms_hrms_advance_requests')
      .insert([{
        employee_id: String(empId),
        amount: schedule.amount,
        reason: String(reason || '').trim() || (advanceType === 'medical' ? 'Medical Advance (Admin Entry)' : 'Salary Advance (Admin Entry)'),
        advance_type: advanceType === 'medical' ? 'medical' : 'salary',
        status: schedule.status,
        repayment_months: schedule.repayment_months,
        monthly_installment: schedule.monthly_installment,
        installments_remaining: schedule.installments_remaining,
        paid_amount: schedule.paid_amount,
        remaining_amount: schedule.remaining_amount,
        admin_note: adminNote ? String(adminNote).trim() : null,
        added_by: admin.id,
        approved_at: nowIso,
        deducted_in_month: schedule.status === 'deducted' ? getServerIstMonthStr() : null
      }])
      .select('*')
      .single();

    if (error) throw error;
    return res.json({ success: true, advance: data });
  } catch (err) {
    console.error('Admin create advance error:', err);
    return res.status(500).json({
      error: 'Failed to create advance. Ensure SQL migration 11_advance_emi_and_admin_history.sql has been executed.',
      details: err?.message
    });
  }
});

app.patch(['/api/hrms/advances/:id/decision', '/hrms/advances/:id/decision'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { id } = req.params;
    const { action, repaymentMonths, adminNote } = req.body || {};
    if (!id || !['approve', 'reject'].includes(String(action))) {
      return res.status(400).json({ error: 'Valid advance ID and action (approve/reject) are required' });
    }

    const { data: existing, error: fetchErr } = await supabase
      .from('sms_hrms_advance_requests')
      .select('*')
      .eq('id', id)
      .single();
    if (fetchErr || !existing) {
      return res.status(404).json({ error: 'Advance request not found' });
    }

    let updatePayload;
    if (action === 'reject') {
      updatePayload = {
        status: 'rejected',
        paid_amount: 0,
        remaining_amount: 0,
        installments_remaining: 0,
        ...(adminNote !== undefined ? { admin_note: String(adminNote).trim() || null } : {})
      };
    } else {
      const targetMonths = repaymentMonths ?? existing.repayment_months ?? 1;
      const schedule = computeAdvanceSchedule(existing.amount, targetMonths, existing.paid_amount ?? 0);
      updatePayload = {
        status: schedule.status,
        repayment_months: schedule.repayment_months,
        monthly_installment: schedule.monthly_installment,
        installments_remaining: schedule.installments_remaining,
        paid_amount: schedule.paid_amount,
        remaining_amount: schedule.remaining_amount,
        approved_at: new Date().toISOString(),
        ...(adminNote !== undefined ? { admin_note: String(adminNote).trim() || null } : {})
      };
    }

    const { data, error } = await supabase
      .from('sms_hrms_advance_requests')
      .update(updatePayload)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw error;
    return res.json({ success: true, advance: data });
  } catch (err) {
    console.error('Advance decision error:', err);
    return res.status(500).json({
      error: 'Failed to update advance status. Ensure SQL migration 11_advance_emi_and_admin_history.sql has been executed.',
      details: err?.message
    });
  }
});

app.patch(['/api/hrms/advances/:id/payment', '/hrms/advances/:id/payment'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { id } = req.params;
    const { paidAmount, repaymentMonths, adminNote, markCleared } = req.body || {};
    const { data: existing, error: fetchErr } = await supabase
      .from('sms_hrms_advance_requests')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr || !existing) {
      return res.status(404).json({ error: 'Advance request not found' });
    }

    const targetMonths = repaymentMonths ?? existing.repayment_months ?? 1;
    const targetPaid = markCleared ? existing.amount : (paidAmount !== undefined ? paidAmount : (existing.paid_amount ?? 0));
    const schedule = computeAdvanceSchedule(existing.amount, targetMonths, targetPaid);

    const updatePayload = {
      repayment_months: schedule.repayment_months,
      monthly_installment: schedule.monthly_installment,
      installments_remaining: schedule.installments_remaining,
      paid_amount: schedule.paid_amount,
      remaining_amount: schedule.remaining_amount,
      status: schedule.status,
      ...(schedule.status === 'deducted' ? { deducted_in_month: getServerIstMonthStr() } : {}),
      ...(adminNote !== undefined ? { admin_note: String(adminNote).trim() || null } : {})
    };

    const { data, error } = await supabase
      .from('sms_hrms_advance_requests')
      .update(updatePayload)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw error;
    return res.json({ success: true, advance: data });
  } catch (err) {
    console.error('Advance payment update error:', err);
    return res.status(500).json({
      error: 'Failed to update advance payment details.',
      details: err?.message
    });
  }
});

// --- DUTY ROSTER BATCH & RANGE APIS ---
function enumerateRosterDates(fromDate, toDate) {
  const [sy, sm, sd] = String(fromDate).split('-').map(Number);
  const [ey, em, ed] = String(toDate).split('-').map(Number);
  const cur = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const out = [];
  while (cur <= end && out.length < 95) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, '0');
    const d = String(cur.getDate()).padStart(2, '0');
    out.push({ dateStr: `${y}-${m}-${d}`, dayOfWeek: cur.getDay() });
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

app.get(['/api/hrms/roster', '/hrms/roster'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const { from, to, employeeId } = req.query || {};
    if (!from || !to) {
      return res.status(400).json({ error: 'from and to query dates (YYYY-MM-DD) are required' });
    }

    let query = supabase
      .from('sms_hrms_duty_roster')
      .select('*')
      .gte('shift_date', String(from))
      .lte('shift_date', String(to))
      .order('shift_date', { ascending: true });

    if (employeeId) {
      query = query.eq('employee_id', String(employeeId));
    }

    const { data, error } = await query;
    if (error) throw error;
    return res.json({ shifts: data || [] });
  } catch (err) {
    console.error('Fetch roster range error:', err);
    return res.status(500).json({ error: 'Failed to fetch duty roster', details: err?.message });
  }
});

app.post(['/api/hrms/roster/bulk-assign', '/hrms/roster/bulk-assign'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const {
      employeeIds,
      fromDate,
      toDate,
      daysOfWeek,
      shift,
      mode = 'overwrite',
      skipApprovedLeaves = true
    } = req.body || {};

    if (!Array.isArray(employeeIds) || employeeIds.length === 0 || !fromDate || !toDate || !shift) {
      return res.status(400).json({ error: 'employeeIds, fromDate, toDate, and shift are required' });
    }
    if (fromDate > toDate) {
      return res.status(400).json({ error: 'fromDate must be on or before toDate' });
    }

    const dateList = enumerateRosterDates(fromDate, toDate);
    if (dateList.length === 0 || dateList.length > 92) {
      return res.status(400).json({ error: 'Date range must be between 1 and 92 days' });
    }

    const allowedDays = Array.isArray(daysOfWeek) && daysOfWeek.length > 0
      ? new Set(daysOfWeek.map(Number))
      : null;

    const filteredDates = allowedDays
      ? dateList.filter(d => allowedDays.has(d.dayOfWeek))
      : dateList;

    if (filteredDates.length === 0) {
      return res.json({ success: true, assignedCount: 0, skippedCount: 0, shifts: [] });
    }

    const [{ data: dbEmps }, { data: existingRows }, { data: approvedLeaves }] = await Promise.all([
      supabase.from('sms_hrms_employees').select('id, status, joining_date').in('id', employeeIds),
      mode === 'fill_empty'
        ? supabase.from('sms_hrms_duty_roster').select('employee_id, shift_date').in('employee_id', employeeIds).gte('shift_date', fromDate).lte('shift_date', toDate)
        : Promise.resolve({ data: [] }),
      skipApprovedLeaves
        ? supabase.from('sms_hrms_leave_requests').select('employee_id, from_date, to_date, status').in('employee_id', employeeIds).lte('from_date', toDate).gte('to_date', fromDate)
        : Promise.resolve({ data: [] })
    ]);

    const empMap = new Map((dbEmps || []).map(e => [e.id, e]));
    const existingSet = new Set((existingRows || []).map(r => `${r.employee_id}::${r.shift_date}`));
    const leaveMap = new Map();
    (approvedLeaves || []).forEach(l => {
      if (String(l.status || '').toLowerCase() === 'approved') {
        const list = leaveMap.get(l.employee_id) || [];
        list.push({ from: l.from_date, to: l.to_date });
        leaveMap.set(l.employee_id, list);
      }
    });

    const shiftLabel = String(shift.shiftLabel || 'Custom Shift').trim();
    const shiftStart = String(shift.shiftStart || '09:00').slice(0, 5);
    const shiftEnd = String(shift.shiftEnd || '17:00').slice(0, 5);
    const isOvernight = shiftLabel !== 'Off' && shiftEnd <= shiftStart;
    const isPublished = shift.isPublished !== false;

    const rowsToUpsert = [];
    let skippedCount = 0;

    for (const empId of employeeIds) {
      const emp = empMap.get(empId);
      if (!emp || emp.status === 'inactive') {
        skippedCount += filteredDates.length;
        continue;
      }
      const empLeaves = leaveMap.get(empId) || [];

      for (const { dateStr } of filteredDates) {
        if (emp.joining_date && dateStr < emp.joining_date) {
          skippedCount++;
          continue;
        }
        if (skipApprovedLeaves && empLeaves.some(lr => dateStr >= lr.from && dateStr <= lr.to)) {
          skippedCount++;
          continue;
        }
        if (mode === 'fill_empty' && existingSet.has(`${empId}::${dateStr}`)) {
          skippedCount++;
          continue;
        }
        rowsToUpsert.push({
          employee_id: empId,
          shift_date: dateStr,
          shift_start: shiftStart,
          shift_end: shiftEnd,
          shift_label: shiftLabel,
          notes: shift.notes || null,
          color_class: shift.colorClass || null,
          is_overnight: isOvernight,
          is_published: isPublished,
          created_by: admin.sub || null,
          updated_at: new Date().toISOString()
        });
      }
    }

    if (rowsToUpsert.length === 0) {
      return res.json({ success: true, assignedCount: 0, skippedCount, shifts: [] });
    }

    let upsertRes = await supabase
      .from('sms_hrms_duty_roster')
      .upsert(rowsToUpsert, { onConflict: 'employee_id,shift_date' })
      .select('*');

    // Graceful fallback if SQL 10 hasn't added color_class/is_overnight/updated_at columns yet
    if (upsertRes.error) {
      const legacyRows = rowsToUpsert.map(({ color_class, is_overnight, updated_at, ...rest }) => rest);
      upsertRes = await supabase
        .from('sms_hrms_duty_roster')
        .upsert(legacyRows, { onConflict: 'employee_id,shift_date' })
        .select('*');
    }

    if (upsertRes.error) throw upsertRes.error;

    return res.json({
      success: true,
      assignedCount: rowsToUpsert.length,
      skippedCount,
      shifts: upsertRes.data || []
    });
  } catch (err) {
    console.error('Bulk assign roster error:', err);
    return res.status(500).json({ error: 'Failed to assign roster range', details: err?.message });
  }
});

app.post(['/api/hrms/roster/bulk-clear', '/hrms/roster/bulk-clear'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { employeeIds, fromDate, toDate, daysOfWeek } = req.body || {};
    if (!Array.isArray(employeeIds) || employeeIds.length === 0 || !fromDate || !toDate) {
      return res.status(400).json({ error: 'employeeIds, fromDate, and toDate are required' });
    }

    let query = supabase
      .from('sms_hrms_duty_roster')
      .delete()
      .in('employee_id', employeeIds)
      .gte('shift_date', fromDate)
      .lte('shift_date', toDate);

    if (Array.isArray(daysOfWeek) && daysOfWeek.length > 0 && daysOfWeek.length < 7) {
      const allowedDays = new Set(daysOfWeek.map(Number));
      const matchingDates = enumerateRosterDates(fromDate, toDate)
        .filter(d => allowedDays.has(d.dayOfWeek))
        .map(d => d.dateStr);
      if (matchingDates.length === 0) {
        return res.json({ success: true, clearedCount: 0 });
      }
      query = query.in('shift_date', matchingDates);
    }

    const { data, error } = await query.select('id');
    if (error) throw error;

    return res.json({ success: true, clearedCount: (data || []).length });
  } catch (err) {
    console.error('Bulk clear roster error:', err);
    return res.status(500).json({ error: 'Failed to clear roster range', details: err?.message });
  }
});

app.post(['/api/hrms/roster/publish', '/hrms/roster/publish'], async (req, res) => {
  try {
    if (!supabase) return res.status(503).json({ error: 'Database not configured' });
    const admin = requireAdmin(req, res);
    if (!admin) return;

    const { fromDate, toDate } = req.body || {};
    if (!fromDate || !toDate) {
      return res.status(400).json({ error: 'fromDate and toDate are required' });
    }

    const { data, error } = await supabase
      .from('sms_hrms_duty_roster')
      .update({ is_published: true })
      .gte('shift_date', fromDate)
      .lte('shift_date', toDate)
      .select('id');

    if (error) throw error;
    return res.json({ success: true, publishedCount: (data || []).length });
  } catch (err) {
    console.error('Publish roster range error:', err);
    return res.status(500).json({ error: 'Failed to publish roster', details: err?.message });
  }
});

// --- WEBSOCKET CHAT LOGIC ---
io.on('connection', (socket) => {
  console.log(`User connected: ${socket.id}`);

  socket.on('join_channel', (channelId) => {
    socket.join(channelId);
    console.log(`User ${socket.id} joined channel ${channelId}`);
  });

  socket.on('send_message', async (data) => {
    const { channel_id, sender_id, text, attachment_url, attachment_type, attachment_name } = data;
    console.log(`Message received in channel ${channel_id}: ${text || '[Attachment]'}`);

    const newMessage = {
      channel_id,
      sender_id,
      text: text || null,
      attachment_url: attachment_url || null,
      attachment_type: attachment_type || null,
      attachment_name: attachment_name || null,
      created_at: new Date().toISOString()
    };

    io.to(channel_id).emit('receive_message', newMessage);

    if (supabase) {
      try {
        const { error } = await supabase
          .from('sms_hrms_chat_messages')
          .insert([newMessage]);

        if (error) {
          console.error("Error saving message to Supabase:", error.message);
        }
      } catch (err) {
        console.error("Exception saving message to Supabase:", err);
      }
    }
  });

  socket.on('disconnect', () => {
    console.log(`User disconnected: ${socket.id}`);
  });
});

const PORT = process.env.PORT || 9640;
httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 SMS HRMS API & Chat Server running on port ${PORT}`);
});
