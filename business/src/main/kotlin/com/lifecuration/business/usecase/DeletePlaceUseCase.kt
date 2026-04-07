package com.lifecuration.business.usecase

import java.util.UUID

interface DeletePlaceUseCase {
    fun delete(id: UUID, userId: UUID)
}
