export const App = ({ active }: { active: boolean }) => (
  <div className={`p-4 ${active ? "bg-brand" : "not-a-class"}`} />
);
