import React, { useState, useEffect } from 'react';
import { Language } from './types';
import { translations } from './core/translations';

// Custom State Hooks
import { useEmployees } from './hooks/useEmployees';
import { useAuth } from './hooks/useAuth';
import { useLeaves } from './hooks/useLeaves';
import { useAttendance } from './hooks/useAttendance';
import { usePayroll } from './hooks/usePayroll';
import { useAdvances } from './hooks/useAdvances';
import { useLocationPins } from './hooks/useLocationPins';
import { useTaskModule } from './hooks/useTaskModule';

// Shared Modal and Auth Components
import LoginScreen from './components/LoginScreen';
import UserProfileModal from './components/UserProfileModal';

// Layout Components
import { AppHeader } from './components/layout/AppHeader';
import { AppSidebar } from './components/layout/AppSidebar';
import { AppMobileNav } from './components/layout/AppMobileNav';
import { AppRouter } from './components/layout/AppRouter';

export default function App() {
  // --- Persistent Bilingual State ---
  const [language, setLanguage] = useState<Language>(() => {
    const saved = localStorage.getItem('hrms_lang');
    return (saved === 'te' || saved === 'en') ? saved : 'en';
  });

  useEffect(() => {
    localStorage.setItem('hrms_lang', language);
  }, [language]);

  const t = translations[language];

  // --- Dynamic Tab Navigation State & Routing ---
  const [activeTab, setActiveTab] = useState<string>(() => {
    const path = window.location.pathname.substring(1);
    const pathToTab: Record<string, string> = {
      'dashboard': 'dashboard',
      'attendance': 'attendance',
      'leave': 'leave',
      'advance': 'advance',
      'payroll': 'payroll',
      'admin-dashboard': 'adminDashboard',
      'directory': 'directory',
      'attendance-overview': 'attendanceOverview',
      'team-attendance': 'attendanceOverview',
      'leave-approvals': 'leaveApprovals',
      'advance-approvals': 'advanceApprovals',
      'run-payroll': 'adminPayroll',
      'office-locations': 'officeLocations',
      'special-events': 'specialEvents',
      'messages': 'messages',
      'admin-settings': 'adminSettings',
      'duty-roster': 'dutyRoster',
      'dutyRoster': 'dutyRoster',
      'missed-punches-admin': 'adminMissedPunches',
      'overtime-approvals': 'overtimeApprovals',
      'missed-punches': 'employeeMissedPunches',
      'field-duty': 'fieldDuty',
      'field-ops': 'fieldOps',
      'tasks': 'tasks',
      'admin-tasks': 'adminTasks',
      'events': 'events',
      'my-roster': 'myRoster',
      'myRoster': 'myRoster'
    };
    
    if (pathToTab[path]) return pathToTab[path];
    return localStorage.getItem('hrms_active_tab') || 'dashboard';
  });
  
  const [showProfileModal, setShowProfileModal] = useState(false);

  // Sync activeTab to LocalStorage and URL
  useEffect(() => {
    localStorage.setItem('hrms_active_tab', activeTab);
    
    const tabToPath: Record<string, string> = {
      'dashboard': 'dashboard',
      'attendance': 'attendance',
      'leave': 'leave',
      'advance': 'advance',
      'payroll': 'payroll',
      'adminDashboard': 'admin-dashboard',
      'directory': 'directory',
      'attendanceOverview': 'attendance-overview',
      'leaveApprovals': 'leave-approvals',
      'advanceApprovals': 'advance-approvals',
      'adminPayroll': 'run-payroll',
      'officeLocations': 'office-locations',
      'specialEvents': 'special-events',
      'messages': 'messages',
      'adminSettings': 'admin-settings',
      'dutyRoster': 'duty-roster',
      'adminMissedPunches': 'missed-punches-admin',
      'overtimeApprovals': 'overtime-approvals',
      'employeeMissedPunches': 'missed-punches',
      'fieldDuty': 'field-duty',
      'fieldOps': 'field-ops',
      'tasks': 'tasks',
      'adminTasks': 'admin-tasks',
      'events': 'events',
      'myRoster': 'my-roster'
    };
    
    const newPath = '/' + (tabToPath[activeTab] || activeTab);
    if (window.location.pathname !== newPath) {
      window.history.pushState(null, '', newPath);
    }
  }, [activeTab]);

  // Handle Browser Back/Forward buttons
  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname.substring(1);
      const pathToTab: Record<string, string> = {
        'dashboard': 'dashboard',
        'attendance': 'attendance',
        'leave': 'leave',
        'advance': 'advance',
        'payroll': 'payroll',
        'admin-dashboard': 'adminDashboard',
        'directory': 'directory',
        'team-attendance': 'attendanceOverview',
        'attendance-overview': 'attendanceOverview',
        'leave-approvals': 'leaveApprovals',
        'advance-approvals': 'advanceApprovals',
        'run-payroll': 'adminPayroll',
        'office-locations': 'officeLocations',
        'special-events': 'specialEvents',
        'messages': 'messages',
        'admin-settings': 'adminSettings',
        'duty-roster': 'dutyRoster',
        'dutyRoster': 'dutyRoster',
        'missed-punches-admin': 'adminMissedPunches',
        'missed-punches': 'employeeMissedPunches',
        'field-duty': 'fieldDuty',
        'field-ops': 'fieldOps',
        'tasks': 'tasks',
        'admin-tasks': 'adminTasks',
        'events': 'events',
        'my-roster': 'myRoster',
        'myRoster': 'myRoster'
      };
      
      if (pathToTab[path]) {
        setActiveTab(pathToTab[path]);
      }
    };
    
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // --- Domain Hooks ---
  const { employees, isLoading, error, loadData, addEmployee, updateEmployee, deleteEmployee, toggleStatus } = useEmployees();
  const { currentUser, currentUserId, login, logout } = useAuth(employees);
  
  const { applyLeave, approveLeave, rejectLeave, deleteLeave, updateBalances } = useLeaves(false, loadData);
  const { toggleCheckIn, updateAttendance, adminOverrideAttendance, deleteAttendanceRecord, forceCloseSession } = useAttendance(false, loadData);
  const { runBulkPayroll, updatePayslip, deletePayslip, generateSinglePayslip } = usePayroll(false, loadData);
  const { submitAdvance, approveAdvance, rejectAdvance, createAdminAdvance, updateAdvancePayment, deleteAdvance } = useAdvances(false, loadData);
  const { addPin } = useLocationPins(currentUser?.id, false);
  const { tasks, createTask, updateTask, updateTaskStatus, deleteTask } = useTaskModule(employees);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // --- Auto Route / Tab Correction On Login Role Swap ---
  useEffect(() => {
    if (!currentUser) return;
    
    const adminTabs = [
      'adminDashboard', 'directory', 'attendanceOverview', 'leaveApprovals',
      'advanceApprovals', 'adminPayroll', 'officeLocations', 'specialEvents',
      'messages', 'adminSettings', 'dutyRoster', 'adminMissedPunches', 'overtimeApprovals', 'fieldOps', 'adminTasks'
    ];
    const employeeTabs = [
      'dashboard', 'attendance', 'leave', 'advance', 'payroll',
      'events', 'messages', 'myRoster', 'employeeMissedPunches', 'fieldDuty', 'tasks'
    ];

    if (currentUser.role === 'admin' && !adminTabs.includes(activeTab)) {
      setActiveTab('adminDashboard');
    } else if (currentUser.role === 'employee' && !employeeTabs.includes(activeTab)) {
      setActiveTab('dashboard');
    }
  }, [currentUserId, currentUser, activeTab]);

  // --- Logout Handler ---
  const handleLogOut = () => {
    logout();
    localStorage.removeItem('hrms_active_tab');
  };

  // If user is not logged in, render Login Screen
  if (!currentUserId || !currentUser) {
    return (
      <LoginScreen
        language={language}
        employees={employees}
        onLoginSuccess={(emp) => {
          login(emp.id, emp);
          loadData();
          if (emp.role === 'admin') {
            setActiveTab('adminDashboard');
          } else {
            setActiveTab('dashboard');
          }
        }}
      />
    );
  }

  // Center spinner for initial database loading
  if (isLoading && employees.length === 0) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-12 h-12 border-4 border-teal-600 border-t-transparent rounded-full animate-spin"></div>
        <p className="mt-4 text-xs font-bold text-slate-400 uppercase tracking-widest animate-pulse">Loading...</p>
      </div>
    );
  }

  // Database Connection / Configuration Fallback Screen
  if (error && employees.length === 0) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-full max-w-md bg-white rounded-[32px] border border-slate-100 p-8 sm:p-10 shadow-xl space-y-6">
          <div className="w-16 h-16 bg-rose-50 text-rose-600 border border-rose-100 rounded-full flex items-center justify-center mx-auto text-2xl font-black">
            !
          </div>
          <div className="space-y-2">
            <h3 className="text-base font-black text-slate-800 tracking-tight">Supabase Connection Required</h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              We couldn't connect or fetch tables. Ensure your Supabase project is active and schemas have been executed.
            </p>
          </div>
          
          <div className="bg-slate-50 border border-slate-200/60 p-4 rounded-xl text-left space-y-2">
            <span className="text-[9px] font-bold uppercase tracking-wider text-teal-600">Quick Setup:</span>
            <ol className="text-[10px] text-slate-500 space-y-1 list-decimal list-inside leading-normal font-medium">
              <li>Open your Supabase SQL Editor</li>
              <li>Run the schema script from <code className="font-mono bg-slate-200/60 px-1 rounded text-slate-700">database/06_all_tables_complete.sql</code></li>
              <li>Verify environment variables in <code className="font-mono bg-slate-200/60 px-1 rounded text-slate-700">.env</code></li>
            </ol>
          </div>

          <div className="pt-2">
            <button 
              onClick={loadData} 
              className="w-full py-3.5 bg-teal-600 hover:bg-teal-700 active:scale-98 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-md shadow-teal-600/10 cursor-pointer transition-all"
            >
              Retry Connection
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div id="app-workspace" className="min-h-screen bg-[#f8fafc] text-slate-800 flex flex-col font-sans transition-colors duration-300 antialiased">
      
      {/* 1. Header Navigation Bar */}
      <AppHeader
        currentUser={currentUser}
        language={language}
        onLanguageChange={setLanguage}
        onOpenProfile={() => setShowProfileModal(true)}
        onLogout={handleLogOut}
        englishLabel={t.english}
        teluguLabel={t.telugu}
      />

      {/* 2. Primary Layout Container */}
      <div id="portal-body-wrapper" className="flex-1 w-full mx-auto px-4 sm:px-6 py-6 md:py-8 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 lg:gap-8 print:p-0 print:m-0">
        
        {/* Desktop Sidebar */}
        <AppSidebar
          currentUser={currentUser}
          language={language}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          dashboardLabel={t.dashboard}
          attendanceLabel={t.attendance}
          leaveLabel={t.leave}
          payrollLabel={t.payroll}
          pendingOvertimeCount={employees.reduce(
            (cnt, e) => cnt + (e.overtimeRequests || []).filter(o => o.status === 'pending').length,
            0
          )}
        />

        {/* Main Content Area */}
        <main id="portal-primary-content" className="lg:col-span-9 print:col-span-12">
          <React.Suspense fallback={
            <div className="min-h-[50vh] flex flex-col items-center justify-center space-y-4">
              <div className="w-10 h-10 border-4 border-teal-600 border-t-transparent rounded-full animate-spin"></div>
              <p className="text-xs font-bold text-slate-400 uppercase tracking-widest animate-pulse">Loading Module...</p>
            </div>
          }>
            <AppRouter
              activeTab={activeTab}
              language={language}
              currentUser={currentUser}
              employees={employees}
              isLocalMode={false}
              tasks={tasks}
              noDataText={t.noData}
              setActiveTab={setActiveTab}
              onToggleCheckIn={toggleCheckIn}
              onAddPin={addPin}
              onApplyLeave={applyLeave}
              onApproveLeave={(reqId, note) =>
                approveLeave(reqId, note, { id: currentUser?.id, name: currentUser?.name })
              }
              onRejectLeave={rejectLeave}
              onDeleteLeave={deleteLeave}
              onSubmitAdvance={submitAdvance}
              onApproveAdvance={approveAdvance}
              onRejectAdvance={rejectAdvance}
              onCreateAdminAdvance={createAdminAdvance}
              onUpdateAdvancePayment={updateAdvancePayment}
              onDeleteAdvance={deleteAdvance}
              onAddEmployee={addEmployee}
              onUpdateEmployee={updateEmployee}
              onDeleteEmployee={deleteEmployee}
              onUpdateBalances={updateBalances}
              onUpdateAttendance={updateAttendance}
              onAdminOverrideAttendance={adminOverrideAttendance}
              onDeleteAttendanceRecord={deleteAttendanceRecord}
              onForceCloseSession={forceCloseSession}
              onRunBulkPayroll={(month: string) => runBulkPayroll(employees, month)}
              onGenerateSinglePayslip={generateSinglePayslip}
              onUpdatePayslip={updatePayslip}
              onDeletePayslip={deletePayslip}
              onCreateTask={createTask}
              onUpdateTask={updateTask}
              onDeleteTask={deleteTask}
              onUpdateTaskStatus={updateTaskStatus}
              onRefreshData={loadData}
            />
          </React.Suspense>
        </main>
      </div>

      {/* 3. Mobile Bottom Navigation */}
      <AppMobileNav
        currentUser={currentUser}
        language={language}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        pendingOvertimeCount={employees.reduce(
          (cnt, e) => cnt + (e.overtimeRequests || []).filter(o => o.status === 'pending').length,
          0
        )}
      />

      {/* User Profile Modal */}
      {showProfileModal && (
        <UserProfileModal
          currentUser={currentUser}
          language={language}
          onClose={() => setShowProfileModal(false)}
          onUpdatePassword={async (newPassword) => {
            await updateEmployee(currentUser.id, { password: newPassword });
          }}
        />
      )}

    </div>
  );
}
