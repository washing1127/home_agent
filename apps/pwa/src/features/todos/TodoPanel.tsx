import type { TodoModel } from '../chat/types';

export interface TodoPanelProps {
  readonly todos: readonly TodoModel[];
  readonly onTodoAction?: ((todoId: string, action: 'complete' | 'snooze') => void) | undefined;
  readonly overlay?: boolean | undefined;
}

const todoStateLabel: Record<TodoModel['state'], string> = {
  due: '今天到期', overdue: '已逾期', upcoming: '即将到期', completed: '已完成', snoozed: '稍后处理', cancelled: '已取消'
};

export function TodoPanel({ todos, onTodoAction, overlay = false }: TodoPanelProps) {
  return <section className={`todo-panel${overlay ? ' todo-panel--overlay' : ''}`} aria-labelledby="todo-heading">
    <h2 id="todo-heading">今日待办</h2>
    {todos.length === 0 ? <p>今天没有待办提醒。</p> : <ul>{todos.map((todo) => {
      const actionable = todo.state === 'due' || todo.state === 'overdue' || todo.state === 'upcoming';
      return <li key={todo.id} className="todo-item">
        <div><strong>{todo.title}</strong><p>{todo.timing} · {todoStateLabel[todo.state]}</p></div>
        {actionable ? <div className="inline-actions"><button type="button" onClick={() => onTodoAction?.(todo.id, 'complete')}>完成{todo.title}</button><button type="button" onClick={() => onTodoAction?.(todo.id, 'snooze')}>稍后提醒{todo.title}</button></div> : null}
      </li>;
    })}</ul>}
  </section>;
}
