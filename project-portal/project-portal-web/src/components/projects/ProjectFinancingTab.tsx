'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, FileSignature, Wallet } from 'lucide-react';
import TokenizationStatus from '@/components/financing/TokenizationStatus';

interface ProjectFinancingTabProps {
    projectId: string;
    canManage: boolean;
}

export default function ProjectFinancingTab({ projectId, canManage }: ProjectFinancingTabProps) {
    return (
        <div className="space-y-6">
            <TokenizationStatus projectId={projectId} />

            {canManage && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <Link
                        href={`/developer/projects/${projectId}/financing`}
                        className="flex items-center justify-between p-4 border border-gray-200 rounded-xl hover:border-emerald-300 hover:bg-gray-50 transition-colors"
                    >
                        <div className="flex items-center gap-3">
                            <div className="p-2 rounded-lg bg-emerald-100 text-emerald-600">
                                <Wallet className="w-5 h-5" />
                            </div>
                            <div>
                                <div className="font-medium text-gray-900">Tokenization Wizard</div>
                                <div className="text-sm text-gray-600">Calculate and mint carbon credits</div>
                            </div>
                        </div>
                        <ArrowRight className="w-4 h-4 text-gray-400" />
                    </Link>
                    <Link
                        href={`/developer/projects/${projectId}/financing`}
                        className="flex items-center justify-between p-4 border border-gray-200 rounded-xl hover:border-emerald-300 hover:bg-gray-50 transition-colors"
                    >
                        <div className="flex items-center gap-3">
                            <div className="p-2 rounded-lg bg-emerald-100 text-emerald-600">
                                <FileSignature className="w-5 h-5" />
                            </div>
                            <div>
                                <div className="font-medium text-gray-900">Forward Sales</div>
                                <div className="text-sm text-gray-600">Manage forward sale agreements</div>
                            </div>
                        </div>
                        <ArrowRight className="w-4 h-4 text-gray-400" />
                    </Link>
                </div>
            )}
        </div>
    );
}
