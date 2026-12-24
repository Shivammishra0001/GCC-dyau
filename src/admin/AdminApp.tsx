import { Navigate, Route, Routes } from 'react-router'
import { AdminLayout } from './AdminLayout'
import { AdminAuthProvider, RequireAdmin } from './auth'
import { ActivitiesPage } from './pages/ActivitiesPage'
import { AnalyticsPage } from './pages/AnalyticsPage'
import { ApplicationDetailPage, ApplicationsPage } from './pages/ApplicationsPage'
import { CandidateDetailPage, CandidatesPage } from './pages/CandidatesPage'
import { ContentPage } from './pages/ContentPage'
import { DashboardPage } from './pages/DashboardPage'
import { InterviewsPage } from './pages/InterviewsPage'
import { JobsPage } from './pages/JobsPage'
import { JobEditorPage } from './pages/JobEditorPage'
import { JobPreviewPage } from './pages/JobPreviewPage'
import { ForgotPasswordPage, LoginPage, ResetPasswordPage } from './pages/LoginPage'
import { SettingsPage } from './pages/SettingsPage'
import { PipelinePage } from './pages/PipelinePage'
import { ScreeningPage } from './pages/ScreeningPage'
import { AutomationPage } from './pages/AutomationPage'
import { TeamPage } from './pages/TeamPage'
import { ReportsPage } from './pages/ReportsPage'
import { IntegrationsPage } from './pages/IntegrationsPage'
import { CommunicationsPage } from './pages/CommunicationsPage'
import { ScrapingPage } from './pages/ScrapingPage'
import { TalentOverviewPage } from './pages/talent/TalentOverviewPage'
import { TalentCandidatesPage } from './pages/talent/TalentCandidatesPage'
import { TalentCandidateDetailPage } from './pages/talent/TalentCandidateDetailPage'
import { TalentMatchPage } from './pages/talent/TalentMatchPage'
import { TalentDuplicatesPage } from './pages/talent/TalentDuplicatesPage'
import { TalentImportsPage } from './pages/talent/TalentImportsPage'
import { HrOverviewPage } from './pages/workforce/HrOverviewPage'
import { OrganisationPage } from './pages/workforce/OrganisationPage'
import { PlacementsPage } from './pages/workforce/PlacementsPage'
import { ReferralsPage } from './pages/workforce/ReferralsPage'
import { ClientsPage } from './pages/workforce/ClientsPage'
import { ClientDetailPage } from './pages/workforce/ClientDetailPage'
import { ProjectsPage } from './pages/workforce/ProjectsPage'

/** Admin portal — mounted at /admin/* and code-split from the public site. */
export default function AdminApp() {
  return (
    <AdminAuthProvider>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route element={<RequireAdmin><AdminLayout /></RequireAdmin>}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route path="hr" element={<HrOverviewPage />} />
          <Route path="organisation" element={<OrganisationPage />} />
          <Route path="placements" element={<PlacementsPage />} />
          <Route path="referrals" element={<ReferralsPage />} />
          <Route path="clients" element={<ClientsPage />} />
          <Route path="clients/:id" element={<ClientDetailPage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="pipeline" element={<PipelinePage />} />
          <Route path="screening" element={<ScreeningPage />} />
          <Route path="automation" element={<AutomationPage />} />
          <Route path="team" element={<TeamPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="communications" element={<CommunicationsPage />} />
          <Route path="scraping" element={<ScrapingPage />} />
          <Route path="talent" element={<TalentOverviewPage />} />
          <Route path="talent/candidates" element={<TalentCandidatesPage />} />
          <Route path="talent/candidates/:id" element={<TalentCandidateDetailPage />} />
          <Route path="talent/match" element={<TalentMatchPage />} />
          <Route path="talent/duplicates" element={<TalentDuplicatesPage />} />
          <Route path="talent/imports" element={<TalentImportsPage />} />
          <Route path="talent/imports/:id" element={<TalentImportsPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="jobs/:id" element={<JobEditorPage />} />
          <Route path="jobs/:id/preview" element={<JobPreviewPage />} />
          <Route path="candidates" element={<CandidatesPage />} />
          <Route path="candidates/:id" element={<CandidateDetailPage />} />
          <Route path="applications" element={<ApplicationsPage />} />
          <Route path="applications/:id" element={<ApplicationDetailPage />} />
          <Route path="interviews" element={<InterviewsPage />} />
          <Route path="analytics" element={<AnalyticsPage />} />
          <Route path="activities" element={<ActivitiesPage />} />
          <Route path="content" element={<ContentPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="dashboard" replace />} />
        </Route>
      </Routes>
    </AdminAuthProvider>
  )
}
