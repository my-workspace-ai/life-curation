package com.lifecuration.business.usecase

interface DeletePlaceUseCase {
    fun delete(id: Long, userId: Long)
}
