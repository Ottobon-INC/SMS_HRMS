import { AttendanceStatus, PunchType } from '../types';
import * as attendanceService from '../lib/services/attendance-service';
import { checkGeofence, resolveAllowedLocations } from '../lib/geofence';
import { getIstDateStr, getIstTimeStr } from '../shared/utils/date-format';

/** Helper: get GPS position with a configurable timeout and accuracy mode */
function getPosition(enableHighAccuracy: boolean, timeout: number, maximumAge: number = 0): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not supported by your browser."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout,
      maximumAge, // 0 = real-time fresh coordinates, preventing stale travel cache
      enableHighAccuracy,
    });
  });
}

export function useAttendance(isLocalMode: boolean, loadData: () => Promise<void>) {
  const toggleCheckIn = async (empId: string, isCurrentlyCheckedIn: boolean, photoData?: string, punchType: PunchType = 'in_office', punchNote?: string, statusOverride?: AttendanceStatus) => {

    if (isLocalMode) {
      alert("Attendance can only be recorded in online mode.");
      return;
    }

    // Guard: Deactivated employees cannot punch in or punch out
    try {
      const cached = localStorage.getItem('hrms_local_employees');
      if (cached) {
        const emps = JSON.parse(cached);
        const emp = emps.find((e: any) => e.id === empId);
        if (emp && emp.status === 'inactive') {
          return {
            success: false,
            error: "Your account has been deactivated by administration. Punch in and punch out are disabled."
          };
        }
      }
    } catch { }

    try {
      let locationStr: string | undefined = undefined;
      let latLngStr: string | undefined = undefined;
      let latitude: number | null = null;
      let longitude: number | null = null;

      let accuracyMeters: number | undefined = undefined;

      // STEP 1: GPS Position Acquisition (Always prioritize fresh high-accuracy satellite/Wi-Fi GPS)
      try {
        let position: GeolocationPosition | null = null;
        try {
          // High-accuracy first (satellite + Wi-Fi) with fresh 0s cache (no stale commute location)
          position = await getPosition(true, 10000, 0);
        } catch (highAccErr) {
          console.warn("High-accuracy GPS attempt note:", highAccErr);
          // Fallback to network location if satellite lock times out
          position = await getPosition(false, 6000, 5000);
        }

        latitude = position.coords.latitude;
        longitude = position.coords.longitude;
        accuracyMeters = position.coords.accuracy;
        latLngStr = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
      } catch (gpsErr: any) {
        console.warn("Could not get GPS position:", gpsErr);

        if (punchType === 'out_of_office' || punchType === 'camp' || punchType === 'field_visit' || punchType === 'system_terminal' || isCurrentlyCheckedIn) {
          locationStr = isCurrentlyCheckedIn
            ? "Punch-out - Location Unknown (GPS Unavailable)"
            : punchType === 'system_terminal'
              ? "Office Workstation / Lab Terminal (Desktop)"
              : "Camp / Field Duty - Location Unknown (GPS Unavailable)";
          latLngStr = "0,0";
        } else {
          let errMsg = "Could not get your GPS location. Please ensure location services are enabled on your device.";
          if (gpsErr?.code === 1) {
            errMsg = "Location access denied in your browser.\n\nPlease tap the lock icon 🔒 next to the website address in Chrome, set Location to 'Allow', and reload.";
          } else if (gpsErr?.code === 2) {
            errMsg = "Location is turned off or unavailable on this device.\n\nPlease turn on Location in your phone's quick settings and ensure Chrome has location permission in Android Settings.";
          } else if (gpsErr?.code === 3) {
            errMsg = "GPS satellite signal timed out.\n\nPlease move closer to a window, door, or open area and try again.";
          }
          return { success: false, error: errMsg };
        }
      }

      // STEP 2: Reverse Geocoding (Optional text address)
      if (latitude !== null && longitude !== null) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);
        try {
          const response = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}`,
            { signal: controller.signal }
          );
          clearTimeout(timeoutId);
          if (response.ok) {
            const data = await response.json();
            const city = data.address.city || data.address.town || data.address.village || data.address.county || '';
            const state = data.address.state || '';
            const suburb = data.address.suburb || data.address.neighbourhood || '';
            locationStr = [suburb, city, state].filter(Boolean).join(', ');
          }
        } catch {
          locationStr = "Location details unavailable";
        }
      }

      // STEP 3: Geofence Verification (Decoupled from GPS error handling!)
      const isCampOrField = punchType === 'camp' || punchType === 'field_visit' || punchType === 'out_of_office';
      const isSystemTerminal = punchType === 'system_terminal';

      if (!isCurrentlyCheckedIn && !isCampOrField && !isSystemTerminal) {
        if (latitude === null || longitude === null) {
          return { success: false, error: "GPS coordinates are required for in-office check-in." };
        }

        try {
          const today = getIstDateStr();
          const allowedLocations = await resolveAllowedLocations(empId, today);
          const geoCheck = checkGeofence(latitude, longitude, allowedLocations, accuracyMeters);
          if (!geoCheck.allowed) {
            return { success: false, geoError: geoCheck };
          }
          locationStr = geoCheck.matchedLocation || locationStr;
        } catch (geoErr: any) {
          console.error("Geofence verification error:", geoErr);
          return {
            success: false,
            error: `Unable to verify office location: ${geoErr.message || 'Server connection error'}. Please try again.`
          };
        }
      } else if (isCurrentlyCheckedIn && !isCampOrField && !isSystemTerminal && latitude !== null && longitude !== null) {
        // Resolve exact office geofence label (e.g. SMS-KGH) on checkout without ever blocking punch-out
        try {
          const today = getIstDateStr();
          const allowedLocations = await resolveAllowedLocations(empId, today);
          const geoCheck = checkGeofence(latitude, longitude, allowedLocations, accuracyMeters);
          if (geoCheck.allowed && geoCheck.matchedLocation) {
            locationStr = geoCheck.matchedLocation;
          }
        } catch {
          // Non-blocking fallback to reverse-geocoded locationStr
        }
      } else if (isCampOrField) {
        locationStr = locationStr ? `Camp/Field (${locationStr})` : 'Camp / Field Assignment';

        // Dispatch real-time alert for Admin notification
        try {
          window.dispatchEvent(new CustomEvent('hrms:outside-camp-alert', {
            detail: {
              employeeId: empId,
              note: punchNote,
              location: locationStr,
              timestamp: new Date().toISOString()
            }
          }));
          const cachedAlerts = JSON.parse(localStorage.getItem('hrms_admin_alerts') || '[]');
          cachedAlerts.unshift({
            id: `alert-${Date.now()}`,
            employeeId: empId,
            type: 'outside_camp',
            title: 'Outside Office Camp Check-In',
            message: `Punched in outside office area: ${punchNote || 'Camp Duty'}`,
            timestamp: new Date().toISOString()
          });
          localStorage.setItem('hrms_admin_alerts', JSON.stringify(cachedAlerts.slice(0, 50)));
        } catch { }
      } else if (isSystemTerminal) {
        locationStr = locationStr || 'Office Workstation / Lab Terminal';
      }

      if (isCurrentlyCheckedIn) {
        const outTimeStr = getIstTimeStr();
        await attendanceService.clockOutEmployee(empId, photoData, locationStr, latLngStr, punchNote, statusOverride);
        await loadData();
        return {
          success: true,
          checkOutTime: outTimeStr,
          checkOutLocation: locationStr || 'Recorded Location',
          workDate: getIstDateStr(),
        };
      } else {
        // 1. Run auto punch-out for unclosed sessions older than 24 hours (never blocks today's check-in)
        try {
          await attendanceService.autoPunchOutExpiredSessions(empId);
        } catch (autoErr) {
          console.warn("Auto punch-out check warning:", autoErr);
        }

        // 2. Seamlessly clock in for today's session
        await attendanceService.clockInEmployee(empId, locationStr, latLngStr, photoData, punchType, punchNote);
      }

      await loadData();
      return { success: true };
    } catch (err: any) {
      console.error("Check-in error:", err);
      const msg = err?.message || err?.details || "Failed to record attendance. Please try again.";
      return { success: false, error: msg };
    }
  };

  const updateAttendance = async (
    empId: string,
    date: string,
    status: AttendanceStatus,
    checkIn?: string,
    checkOut?: string
  ) => {
    if (isLocalMode) {
      alert("Attendance can only be edited in online mode.");
      return;
    }
    await attendanceService.updateAttendanceRecord(empId, date, status, checkIn, checkOut);
    await loadData();
  };

  const adminOverrideAttendance = async (input: attendanceService.AdminAttendanceOverrideInput) => {
    if (isLocalMode) {
      alert("Attendance can only be edited in online mode.");
      return;
    }
    await attendanceService.adminOverrideAttendance(input);
    await loadData();
  };

  const deleteAttendanceRecord = async (params: { recordId?: string; empId?: string; date?: string }) => {
    if (isLocalMode) {
      alert("Attendance can only be deleted in online mode.");
      return;
    }
    await attendanceService.deleteAdminAttendanceRecord(params);
    await loadData();
  };

  const forceCloseSession = async (empId: string, date: string, time?: string) => {
    if (isLocalMode) {
      alert("Attendance can only be edited in online mode.");
      return;
    }

    try {
      await attendanceService.forceCloseAttendanceSession(empId, date, time);
    } catch (err) {
      console.error("Error in force close session:", err);
    }

    await loadData();
  };

  return {
    toggleCheckIn,
    updateAttendance,
    adminOverrideAttendance,
    deleteAttendanceRecord,
    forceCloseSession
  };
}
