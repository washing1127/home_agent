import { Route, Routes } from 'react-router-dom';
export function App() {
  return (
    <Routes>
      <Route path="/" element={<main><h1>家庭健康助理</h1></main>} />
      <Route path="*" element={<main><h1>页面不存在</h1></main>} />
    </Routes>
  );
}
