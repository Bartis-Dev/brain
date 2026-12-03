import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Dashboard } from "./pages/Dashboard";
import { Entry } from "./pages/Entry";
import { Files } from "./pages/Files";
import { HistoryPage } from "./pages/History";
import { Keys } from "./pages/Keys";
import { Log } from "./pages/Log";
import { Notes } from "./pages/Notes";
import { People } from "./pages/People";
import { Project } from "./pages/Project";
import { Projects } from "./pages/Projects";
import { Roadmaps } from "./pages/Roadmaps";
import { Secrets } from "./pages/Secrets";
import { Todos } from "./pages/Todos";
import { Trash } from "./pages/Trash";
import { Shell } from "./shell/Shell";

export function App() {
  return (
    <BrowserRouter basename="/dashboard">
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Dashboard />} />
          <Route path="projects" element={<Projects />} />
          <Route path="projects/:slug" element={<Project />} />
          <Route path="todos" element={<Todos />} />
          <Route path="roadmaps" element={<Roadmaps />} />
          <Route path="notes" element={<Notes />} />
          <Route path="files" element={<Files />} />
          <Route path="entry/:kind/:id" element={<Entry />} />
          <Route path="history/:entity/:key" element={<HistoryPage />} />
          <Route path="people" element={<People />} />
          <Route path="secrets" element={<Secrets />} />
          <Route path="keys" element={<Keys />} />
          <Route path="trash" element={<Trash />} />
          <Route path="log" element={<Log />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
