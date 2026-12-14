import { useState, useEffect } from 'react';
import type { Tool, ToolBorrow } from '../../../shared/types';
import { getTools, createTool, deleteTool, getToolBorrows, borrowTool, returnTool } from '../api';
import { useUser } from '../context/UserContext';

type ToolBorrowSummary = ToolBorrow & {
  toolName: string;
  userName: string;
  color: string;
};

const getErrorMessage = (error: unknown, fallback: string) => {
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const response = (error as { response?: { data?: { error?: string } } }).response;
    if (response?.data?.error) return response.data.error;
  }
  return fallback;
};

export default function BorrowedTools() {
  const { currentUser } = useUser();
  const [tools, setTools] = useState<Tool[]>([]);
  const [borrows, setBorrows] = useState<ToolBorrowSummary[]>([]);
  const [newToolName, setNewToolName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    loadTools();
    loadBorrows();
  }, []);

  const loadTools = async () => {
    try {
      const res = await getTools();
      setTools(res.data);
    } catch (err) {
      console.error('Erreur lors du chargement des outils :', err);
      setError(getErrorMessage(err, 'Impossible de charger la liste des outils.'));
    }
  };

  const loadBorrows = async () => {
    try {
      const res = await getToolBorrows();
      setBorrows(res.data);
    } catch (err) {
      console.error('Erreur lors du chargement des emprunts :', err);
      setError(getErrorMessage(err, 'Impossible de charger les emprunts.'));
    }
  };

  const handleAddTool = async () => {
    if (!newToolName.trim()) return;
    setLoading(true);
    try {
      await createTool(newToolName);
      setNewToolName('');
      setError('');
      await loadTools();
    } catch (err) {
      setError(getErrorMessage(err, "Erreur lors de l'ajout de l'outil."));
    } finally {
      setLoading(false);
    }
  };

  const handleBorrowTool = async (toolId: number) => {
    if (!currentUser) {
      setError('Utilisateur introuvable.');
      return;
    }
    try {
      await borrowTool(toolId);
      setError('');
      await Promise.all([loadBorrows(), loadTools()]);
    } catch (err) {
      console.error("Erreur lors de l'emprunt de l'outil :", err);
      setError(getErrorMessage(err, "Erreur lors de l'emprunt de l'outil."));
    }
  };

  const handleReturnTool = async (borrowId: number) => {
    try {
      await returnTool(borrowId);
      setError('');
      await Promise.all([loadBorrows(), loadTools()]);
    } catch (err) {
      console.error("Erreur lors de la restitution de l'outil :", err);
      setError(getErrorMessage(err, 'Erreur lors de la restitution de l’outil.'));
    }
  };

  const handleDeleteTool = async (toolId: number) => {
    try {
      await deleteTool(toolId);
      setError('');
      await Promise.all([loadTools(), loadBorrows()]);
    } catch (err) {
      console.error("Erreur lors de la suppression de l'outil :", err);
      setError(getErrorMessage(err, "Erreur lors de la suppression de l'outil."));
    }
  };

  const getToolBorrow = (toolId: number) => borrows.find((b) => b.toolId === toolId);

  return (
    <div className="w-full">
      <h2 className="text-2xl font-bold mb-6">Outils empruntés</h2>
      {error && <p role="alert" className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}

      {/* Currently Borrowed */}
      <div className="mb-8">
        <h3 className="text-xl font-semibold mb-4">Emprunts en cours</h3>
        <p className="mb-3 text-sm text-gray-600">Un outil retiré de la liste reste visible ici tant qu’il n’a pas été restitué.</p>
        {borrows.length === 0 ? (
          <p className="text-gray-500">Aucun outil actuellement emprunté</p>
        ) : (
          <div className="space-y-2">
            {borrows.map((borrow) => (
              <div
                key={borrow.id}
                className="p-4 bg-yellow-50 border-2 border-yellow-200 rounded flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-center"
              >
                <div>
                  <p className="font-semibold">{borrow.toolName}</p>
                  <p className="text-sm text-gray-600">
                    Emprunté par{' '}
                    <span style={{ color: borrow.color }} className="font-semibold">
                      {borrow.userName}
                    </span>{' '}
                    le {new Date(borrow.borrowDate).toLocaleDateString('fr-FR')}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(currentUser?.id === borrow.userId || currentUser?.role === 'admin') && (
                    <button
                      onClick={() => handleReturnTool(borrow.id)}
                      className="px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600"
                    >
                      Restituer
                    </button>
                  )}
                  <button
                    onClick={() => handleDeleteTool(borrow.toolId)}
                    className="px-4 py-2 bg-gray-300 rounded hover:bg-gray-400"
                  >
                    Retirer de la liste
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Available Tools */}
      <div className="mb-8">
        <h3 className="text-xl font-semibold mb-4">Outils disponibles</h3>
        <div className="space-y-2 mb-4">
          {tools
            .filter((tool) => !getToolBorrow(tool.id))
            .map((tool) => (
              <div
                key={tool.id}
                className="p-4 bg-green-50 border-2 border-green-200 rounded flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-center"
              >
                <p className="font-semibold">{tool.name}</p>
                <div className="flex flex-wrap gap-2">
                    <button
                    onClick={() => handleBorrowTool(tool.id)}
                      className="flex-1 px-3 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 sm:flex-none"
                  >
                    Emprunter
                  </button>
                  <button
                    onClick={() => handleDeleteTool(tool.id)}
                    className="flex-1 px-3 py-2 bg-gray-300 hover:bg-gray-400 rounded sm:flex-none"
                  >
                    Retirer de la liste
                  </button>
                </div>
              </div>
            ))}
        </div>

        {/* Add New Tool */}
        <div className="p-4 border-2 border-gray-300 rounded">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              placeholder="Nom de l'outil"
              value={newToolName}
              onChange={(e) => setNewToolName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddTool()}
              className="flex-1 p-2 border-2 border-gray-300 rounded focus:outline-none focus:border-blue-500"
            />
            <button
              onClick={handleAddTool}
              disabled={loading || !newToolName.trim()}
              className="px-6 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-50 font-semibold"
            >
              {loading ? 'Ajout...' : '+ Ajouter un outil'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
